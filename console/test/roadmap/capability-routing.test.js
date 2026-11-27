import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { normalizeChatRequest } from "../../lib/chat-request.js";
import { capabilityMismatch, deploymentCapabilities } from "../../lib/model-capabilities.js";
import { disposableDatabase, importRoute, stubProvider } from "./fixtures.js";

const small = { provider: "groq", model: "openai/gpt-oss-20b" };
const large = { provider: "groq", model: "openai/gpt-oss-120b" };
const unknown = { provider: "inception", model: "mercury-3" };
const history = [{ role: "user", content: "My name is Ada." }, { role: "assistant", content: "Hello." },
  { role: "user", content: "What is my name?" }];

test("requires catalog evidence and checks the context boundary", () => {
  const { data: [, , request] } = normalizeChatRequest({ messages: history, max_completion_tokens: 2048 });
  assert.equal(deploymentCapabilities(unknown), null);
  assert.deepEqual(capabilityMismatch(request, unknown),
    { field: "messages", code: "unsupported_capability:message_history" });
  const context = deploymentCapabilities(small).context_tokens;
  assert.equal(capabilityMismatch({ ...request, contextInput: context - request.maxTokens }, small), undefined);
  assert.deepEqual(capabilityMismatch({ ...request, contextInput: context - request.maxTokens + 1 }, small),
    { field: "max_completion_tokens", code: "context_limit" });
  assert.deepEqual(capabilityMismatch({ ...request, maxTokens: 65537 }, small),
    { field: "max_completion_tokens", code: "output_limit" });
});

test("capability routing respects project order, cooldowns and explicit deployment IDs", {
  timeout: 180_000,
}, async (t) => {
  const { db, url, closeWithDatabase } = await disposableDatabase(t);
  const upstream = await stubProvider(t, (_body, response) => {
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      choices: [{ message: { content: "Ada" }, finish_reason: "stop" }],
    }));
  });
  const fetch = globalThis.fetch;
  const calls = t.mock.method(globalThis, "fetch", (input, init) => {
    assert.equal(input, upstream.url);
    return fetch(input, init);
  });
  process.env.DATABASE_URL = url;
  process.env.PROVIDER_CREDENTIALS_KEY = randomBytes(32).toString("hex");
  const { providers } = await import("../../lib/provider-config.js");
  providers.groq.url = upstream.url;
  const { pool } = await import("../../lib/db.js");
  closeWithDatabase(pool);
  const { createKey } = await import("../../lib/api-keys.js");
  const { encryptProviderKey } = await import("../../lib/provider-credentials.js");
  const { POST } = await importRoute("v1/chat/completions/route.js");
  const { GET } = await importRoute("v1/models/route.js");
  for (const provider of ["groq", "inception"]) {
    await db.query("INSERT INTO provider_credentials(provider,encrypted_key) VALUES ($1,$2)",
      [provider, encryptProviderKey(provider, "fixture")]);
  }
  await db.query("INSERT INTO provider_cooldowns(provider,model,until_at) VALUES ('groq',$1,now()+interval '5 minutes')",
    [small.model]);
  const { rows: [project] } = await db.query(
    "INSERT INTO projects(name,routing_models,prioritize_fast_models) VALUES ('capabilities',$1,true) RETURNING id",
    [JSON.stringify([unknown, small, large])],
  );
  const key = await createKey(db, project.id, 1);
  const headers = { Authorization: "Bearer " + key, "Content-Type": "application/json" };
  const list = await GET(new Request("http://localhost/v1/models", { headers }));
  const { data } = await list.json();
  assert.equal(data[0].multi_llm.capabilities, null);
  assert.equal(data[1].multi_llm.capability_catalog_version, 3);
  assert.ok(data[1].multi_llm.capabilities.features.includes("streamed_function_tools"));
  assert.ok(data[1].multi_llm.capabilities.verified_at);
  assert.ok(data[1].multi_llm.capabilities.sources.length);

  const complete = (model) => POST(new Request("http://localhost/v1/chat/completions", {
    method: "POST", headers, body: JSON.stringify({ model, messages: history, max_completion_tokens: 2048 }),
  }));
  const response = await complete("auto");
  assert.equal(response.status, 200);
  assert.equal((await response.json()).model, large.model);
  assert.equal(calls.mock.callCount(), 1);
  const { rows } = await db.query(
    "SELECT reason FROM call_attempts WHERE call_id=$1 ORDER BY attempt_no",
    [response.headers.get("x-request-id")],
  );
  assert.deepEqual(rows.map(({ reason }) => reason), ["unsupported_capability:message_history", "model cooldown", null]);

  const pinned = await complete("groq:" + small.model);
  assert.equal(pinned.status, 503);
  const forbidden = await complete("groq:unknown");
  assert.equal(forbidden.status, 400);
  assert.equal((await forbidden.json()).error.param, "model");
  assert.equal(calls.mock.callCount(), 1);
});
