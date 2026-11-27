import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { applyMigrations, disposableDatabase, importRoute, stubProvider } from "./fixtures.js";
import { cacheSimilarity, cacheSimilarityThreshold, clearProjectCache, embedCachePrompt, purgeExpiredCache,
  storeCacheEntry } from "../../lib/semantic-cache.js";
import { defaultWorkspaceId } from "../../lib/workspaces.js";

const prompt = "Summarize the three causes of seasonal flooding.";
const paraphrase = "Could you summarize the three causes of seasonal flooding.";

test("calibrated wrapper matches preserve task arguments and reject near misses", () => {
  const reference = embedCachePrompt(prompt);
  const labels = [
    [paraphrase, true],
    ["Please summarize the three causes of seasonal flooding.", true],
    ["Summarize the five causes of seasonal flooding.", false],
    ["Summarize the three causes of seasonal flooding without mentioning rainfall.", false],
    ["Summarize the three causes of seasonal drought.", false],
    ["Summarize the three causes of Seasonal flooding.", false],
  ];
  for (const [text, expected] of labels) {
    const candidate = embedCachePrompt(text);
    const hit = candidate.key === reference.key &&
      cacheSimilarity(candidate.vector, reference.vector) >= cacheSimilarityThreshold;
    assert.equal(hit, expected, text);
  }
  assert.equal(embedCachePrompt("Hi"), null);
});

test("semantic cache stays within eligible routes, project budgets and tenant boundaries", { timeout: 180_000 }, async (t) => {
  const { db, url, closeWithDatabase } = await disposableDatabase(t, { through: 21 });
  await applyMigrations(db, { after: 21 });
  let upstreamCount = 0;
  const stub = await stubProvider(t, (_body, response) => {
    upstreamCount++;
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      choices: [{ message: { content: "Response " + upstreamCount }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 12 },
    }));
  });
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input, init) => {
    assert.equal(input, stub.url);
    return fetch(input, init);
  });
  process.env.DATABASE_URL = url;
  process.env.PROVIDER_CREDENTIALS_KEY = randomBytes(32).toString("hex");
  const { providers } = await import("../../lib/provider-config.js");
  providers.groq.url = stub.url;
  const { pool } = await import("../../lib/db.js");
  closeWithDatabase(pool);
  const { createKey } = await import("../../lib/api-keys.js");
  const { saveProviderCredential } = await import("../../lib/provider-credentials.js");
  const { createConversation } = await import("../../lib/conversations.js");
  const { POST } = await importRoute("v1/chat/completions/route.js");
  const { POST: turn } = await importRoute("v1/multi-llm/conversations/[id]/turns/route.js");
  const workspace = randomUUID();
  await db.query("INSERT INTO workspaces(id,name) VALUES ($1,'Foreign')", [workspace]);
  await db.query("INSERT INTO inference_settings(workspace_id) VALUES ($1)", [workspace]);
  for (const scope of [defaultWorkspaceId, workspace]) await saveProviderCredential(db, scope, "groq", { key: "fixture" });
  const routes = [{ provider: "groq", model: "openai/gpt-oss-20b" }];
  async function project(scope, enabled) {
    const { rows: [row] } = await db.query(
      `INSERT INTO projects(workspace_id,name,routing_models,requests_per_minute,semantic_cache_enabled)
       VALUES ($1,'Fixture',$2,50,$3) RETURNING id`,
      [scope, JSON.stringify(routes), enabled],
    );
    return { id: row.id, key: await createKey(db, row.id, 1, scope) };
  }
  const first = await project(defaultWorkspaceId, true);
  const second = await project(defaultWorkspaceId, true);
  const foreign = await project(workspace, true);
  const disabled = await project(defaultWorkspaceId, false);

  const header = (key) => ({ Authorization: "Bearer " + key, "Content-Type": "application/json" });
  function request(owner, text = prompt, options = {}, extraHeaders = {}) {
    return POST(new Request("http://localhost/v1/chat/completions", {
      method: "POST", headers: { ...header(owner.key), ...extraHeaders },
      body: JSON.stringify({ messages: [{ role: "user", content: text }], ...options }),
    }));
  }
  async function miss(owner, text, options, headers) {
    const count = upstreamCount;
    const response = await request(owner, text, options, headers);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-multi-llm-cache"), null);
    assert.equal(upstreamCount, count + 1);
    return response;
  }

  await t.test("authorized equivalent requests reuse the response and report zero upstream usage", async () => {
    const warm = await miss(first);
    const content = (await warm.json()).choices[0].message.content;
    const count = upstreamCount;
    const hit = await request(first, paraphrase);
    assert.equal(hit.status, 200);
    assert.equal(hit.headers.get("x-multi-llm-cache"), "HIT");
    const output = await hit.json();
    assert.equal(output.choices[0].message.content, content);
    assert.deepEqual(output.usage, {
      prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, estimated: false, cache_hit: true,
    });
    const id = hit.headers.get("x-request-id");
    const { rows: [audit] } = await db.query(
      "SELECT cache_hit,submitted,input_tokens,output_tokens FROM calls WHERE id=$1", [id],
    );
    assert.deepEqual(audit, { cache_hit: true, submitted: false, input_tokens: 0, output_tokens: 0 });
    assert.equal((await db.query("SELECT 1 FROM call_attempts WHERE call_id=$1", [id])).rowCount, 0);
    assert.equal(upstreamCount, count);
  });

  await t.test("separates project and workspace caches and bypasses private and durable requests", async () => {
    for (const owner of [second, foreign, disabled, disabled]) await miss(owner);
    await miss(first, "Summarize the five causes of seasonal flooding.");
    await miss(first, prompt, {}, { "Cache-Control": "no-store" });
    await miss(first, prompt, {}, { "Cache-Control": "private" });
    const conversation = await createConversation(db, first.id);
    const count = upstreamCount;
    const response = await turn(new Request("http://localhost/v1/multi-llm/conversations/" + conversation.id + "/turns", {
      method: "POST", headers: { ...header(first.key), "Idempotency-Key": "durable" },
      body: JSON.stringify({ expected_revision: 0, message: { role: "user", content: prompt } }),
    }), { params: Promise.resolve({ id: conversation.id }) });
    assert.equal(response.status, 200);
    assert.equal(upstreamCount, count + 1);
    await (await miss(first, prompt, { stream: true })).text();
    await miss(first, prompt, { tools: [{ type: "function", function: { name: "lookup" } }], tool_choice: "none" });
    await miss(first, prompt, { messages: [
      { role: "system", content: "Answer in French." }, { role: "user", content: prompt },
    ] });
  });

  await t.test("invalidates policy, honors expiry and fences writes after deletion", async () => {
    await db.query("UPDATE inference_settings SET fallback=NOT fallback WHERE workspace_id=$1", [defaultWorkspaceId]);
    await miss(first);
    await db.query("UPDATE projects SET semantic_cache_epoch=semantic_cache_epoch+1 WHERE id=$1", [first.id]);
    await miss(first);
    const expire = () => db.query(
      "UPDATE semantic_cache_entries SET expires_at=now()-interval '1 second' WHERE project_id=$1", [first.id],
    );
    await expire();
    await miss(first);
    await expire();
    assert.ok(await purgeExpiredCache(db) > 0);
    await miss(first);
    const { rows: [old] } = await db.query(
      `SELECT p.semantic_cache_epoch,c.partition_key,c.prompt_key,c.embedding
       FROM projects p JOIN semantic_cache_entries c ON c.project_id=p.id WHERE p.id=$1`, [first.id],
    );
    assert.equal(await clearProjectCache(pool, workspace, first.id), false);
    assert.equal(await clearProjectCache(pool, defaultWorkspaceId, first.id), true);
    await storeCacheEntry(db, {
      epoch: old.semantic_cache_epoch, projectId: first.id, workspaceId: defaultWorkspaceId,
      prompt: { key: old.prompt_key, vector: old.embedding },
    }, old.partition_key, { content: "stale write", finishReason: "stop" });
    assert.equal((await db.query("SELECT 1 FROM semantic_cache_entries WHERE project_id=$1", [first.id])).rowCount, 0);
    await miss(first);
    await db.query("UPDATE projects SET requests_per_minute=1 WHERE id=$1", [first.id]);
    const count = upstreamCount;
    const rejected = await request(first);
    assert.equal(rejected.status, 429);
    assert.equal(upstreamCount, count);
  });
});
