import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { disposableDatabase, importRoute, stubProvider } from "./fixtures.js";

const encoded = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGklEQVR42mO8IyLCQApgYiARjGoY1TB0NAAATz0BJHAVIksAAAAASUVORK5CYII=";
const url = "data:image/png;base64," + encoded;
const image = (url) => ({ type: "image_url", image_url: { url } });
const parts = [
  { type: "text", text: "Explain what color is shown." },
  image(url),
  { type: "text", text: "Answer briefly." },
];
const gemini = "gemini-3.1-flash-lite";

test("inline vision input preserves order, enforces limits and protects media", { timeout: 180_000 }, async (t) => {
  const { db, url: databaseUrl, closeWithDatabase } = await disposableDatabase(t);
  let providerError = false;
  const stub = await stubProvider(t, (_body, response) => {
    response.writeHead(providerError ? 400 : 200, { "Content-Type": "application/json" }).end(JSON.stringify(
      providerError ? { error: { message: "Invalid image data " + url } }
        : { choices: [{ message: { content: "Red" }, finish_reason: "stop" }] },
    ));
  });
  const fetch = globalThis.fetch;
  const calls = t.mock.method(globalThis, "fetch", (input, init) => {
    assert.equal(input, stub.url);
    return fetch(input, init);
  });
  process.env.DATABASE_URL = databaseUrl;
  process.env.PROVIDER_CREDENTIALS_KEY = randomBytes(32).toString("hex");
  const { providers } = await import("../../lib/provider-config.js");
  providers.gemini.url = providers.groq.url = stub.url;
  const { pool } = await import("../../lib/db.js");
  closeWithDatabase(pool);
  const { createKey } = await import("../../lib/api-keys.js");
  const { saveProviderCredential } = await import("../../lib/provider-credentials.js");
  const { createConversation } = await import("../../lib/conversations.js");
  const { defaultWorkspaceId } = await import("../../lib/workspaces.js");
  const { POST } = await importRoute("v1/chat/completions/route.js");
  const { POST: turn } = await importRoute("v1/multi-llm/conversations/[id]/turns/route.js");
  for (const id of ["gemini", "groq"]) await saveProviderCredential(db, defaultWorkspaceId, id, { key: "fixture" });
  const { rows: [project] } = await db.query(
    "INSERT INTO projects(name,routing_models,requests_per_minute,semantic_cache_enabled) VALUES('vision',$1,30,true) RETURNING id",
    [JSON.stringify([{ provider: "groq", model: "openai/gpt-oss-20b" }, { provider: "gemini", model: gemini }])],
  );
  const key = await createKey(db, project.id, 1);
  const headers = { Authorization: "Bearer " + key, "Content-Type": "application/json" };
  const message = { role: "user", content: parts };
  const send = (overrides = {}) => POST(new Request("http://localhost/v1/chat/completions", {
    method: "POST", headers, body: JSON.stringify({ messages: [message], ...overrides }),
  }));

  await t.test("skips text-only providers, preserves order, and estimates image usage without caching it", async () => {
    for (const stream of [false, true]) {
      const response = await send({ stream });
      assert.equal(response.status, 200);
      if (stream) assert.match(await response.text(), /data: \[DONE\]/);
      else {
        const body = await response.json();
        assert.equal(body.model, gemini);
        assert.equal(body.choices[0].message.content, "Red");
        assert.ok(body.usage.prompt_tokens >= 258);
      }
      assert.deepEqual(stub.requests.at(-1).body.messages, [message]);
      const audit = await db.query(
        "SELECT to_jsonb(c) AS call FROM calls c WHERE id=$1", [response.headers.get("x-request-id")],
      );
      assert.ok(audit.rows[0].call.reserved_tokens >= 514);
      assert.doesNotMatch(JSON.stringify(audit.rows[0]), /data:image|iVBORw0KGgo/);
    }
    assert.equal(calls.mock.callCount(), 2);
    assert.equal((await db.query("SELECT 1 FROM semantic_cache_entries")).rowCount, 0);
  });

  await t.test("rejects wrong MIME, external sources, excessive images and text-only deployments before calling upstream", async () => {
    const before = calls.mock.callCount();
    const bigPixels = Buffer.from(encoded, "base64");
    bigPixels.writeUInt32BE(3000, 16);
    bigPixels.writeUInt32BE(3000, 20);
    const midPixels = Buffer.from(encoded, "base64");
    midPixels.writeUInt32BE(1500, 16);
    midPixels.writeUInt32BE(1500, 20);
    const mid = image("data:image/png;base64," + midPixels.toString("base64"));
    for (const content of [
      [image("https://example.test/image.png")],
      [image("data:image/jpeg;base64," + encoded)],
      [image("data:image/png;base64," + encoded.slice(0, -4) + "@===")],
      [image("data:image/png;base64," + Buffer.alloc(1024 * 1024 + 1).toString("base64"))],
      [image("data:image/png;base64," + bigPixels.toString("base64"))],
      [image(url), image(url), image(url), image(url), image(url)],
      [mid, mid],
      [image(url), ...Array.from({ length: 32 }, () => ({ type: "text", text: "x" }))],
    ]) {
      const response = await send({ messages: [{ role: "user", content }] });
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error.param, "messages");
    }
    const incompatible = await send({ model: "groq:openai/gpt-oss-20b" });
    assert.equal(incompatible.status, 400);
    assert.equal((await incompatible.json()).error.param, "messages");
    const largeText = await send({ messages: [{ role: "user", content: "x".repeat(65536) }] });
    assert.equal(largeText.status, 413);
    assert.equal(calls.mock.callCount(), before);
  });

  await t.test("rejects stored media and redacts provider errors", async () => {
    const before = calls.mock.callCount();
    const conversation = await createConversation(db, project.id);
    const incoming = new Request("http://localhost/v1/multi-llm/conversations/" + conversation.id + "/turns", {
      method: "POST", headers: { ...headers, "Idempotency-Key": "vision" },
      body: JSON.stringify({ expected_revision: 0, message }),
    });
    const response = await turn(incoming, { params: Promise.resolve({ id: conversation.id }) });
    assert.equal(response.status, 400);
    assert.equal(calls.mock.callCount(), before);
    assert.equal((await db.query("SELECT 1 FROM conversation_messages")).rowCount, 0);

    providerError = true;
    const failed = await send();
    assert.equal(failed.status, 502);
    assert.doesNotMatch(await failed.text(), /data:image|iVBORw0KGgo/);
    const { rows: [audit] } = await db.query("SELECT error_message FROM calls WHERE id=$1",
      [failed.headers.get("x-request-id")]);
    assert.doesNotMatch(audit.error_message, /data:image|iVBORw0KGgo/);
    await db.query("UPDATE projects SET monthly_token_budget=100 WHERE id=$1", [project.id]);
    const capped = await send();
    assert.equal(capped.status, 429);
    assert.equal((await capped.json()).error.code, "project_token_budget");
    assert.equal(calls.mock.callCount(), before + 1);
  });
});
