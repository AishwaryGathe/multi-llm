import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { disposableDatabase, importRoute, stubProvider } from "./fixtures.js";

const messages = [{ role: "user", content: "Say hello." }];
const usage = { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 };
const model = "mercury-3";
const providerKey = "fixture-provider-key";

function reply(body, response) {
  if (!body.stream) {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({
      choices: [{ message: { content: "Hello!" }, finish_reason: "stop" }],
      usage,
    }));
    return;
  }
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const event of [
    { choices: [{ delta: { content: "Hel" } }] },
    { choices: [{ delta: { content: "lo!" } }] },
    { choices: [{ delta: {}, finish_reason: "stop" }], usage },
  ]) response.write("data: " + JSON.stringify(event) + "\n\n");
  response.end("data: [DONE]\n\n");
}

test("public Chat Completions baseline", { timeout: 180_000 }, async (t) => {
  const { db, url, closeWithDatabase } = await disposableDatabase(t);
  const provider = await stubProvider(t, reply);
  const localFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input, init) => {
    assert.equal(input, provider.url, "fixture must only call the local provider");
    return localFetch(input, init);
  });
  const originalDbUrl = process.env.DATABASE_URL;
  const originalKey = process.env.PROVIDER_CREDENTIALS_KEY;
  t.after(() => {
    if (originalDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDbUrl;
    if (originalKey === undefined) delete process.env.PROVIDER_CREDENTIALS_KEY;
    else process.env.PROVIDER_CREDENTIALS_KEY = originalKey;
  });
  process.env.DATABASE_URL = url;
  process.env.PROVIDER_CREDENTIALS_KEY = randomBytes(32).toString("hex");
  const { providers } = await import("../../lib/provider-config.js");
  const originalProviderUrl = providers.inception.url;
  t.after(() => { providers.inception.url = originalProviderUrl; });
  providers.inception.url = provider.url;
  const { pool } = await import("../../lib/db.js");
  closeWithDatabase(pool);
  const { createKey } = await import("../../lib/api-keys.js");
  const { encryptProviderKey } = await import("../../lib/provider-credentials.js");
  const { POST } = await importRoute("v1/chat/completions/route.js");
  await db.query("INSERT INTO provider_credentials(provider, encrypted_key) VALUES ($1, $2)",
    ["inception", encryptProviderKey("inception", providerKey)]);

  async function projectKey(name, rate = 5) {
    const { rows: [project] } = await db.query(
      "INSERT INTO projects(name, requests_per_minute, routing_models) VALUES ($1, $2, $3) RETURNING id",
      [name, rate, JSON.stringify([{ provider: "inception", model }])],
    );
    return createKey(db, project.id, 1);
  }

  const key = await projectKey("baseline");
  function request(options = {}, token = key) {
    return POST(new Request("http://localhost/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ messages, ...options }),
    }));
  }

  function assertProviderRequest(index, maxTokens, stream) {
    assert.deepEqual(provider.requests[index], {
      method: "POST",
      authorization: "Bearer " + providerKey,
      body: { model, messages, max_completion_tokens: maxTokens, reasoning_effort: "instant", stream },
    });
  }

  await t.test("legacy alias and default tokens return a complete response", async () => {
    const response = await request({ model: "gemma-4-e2b" });
    assert.equal(response.status, 200);
    const id = response.headers.get("x-request-id");
    assert.match(id, /^[\da-f-]{36}$/);
    const body = await response.json();
    assert.ok(Number.isInteger(body.created));
    assert.deepEqual(body, {
      id: "chatcmpl-" + id, object: "chat.completion", created: body.created,
      model, provider: "inception",
      choices: [{ index: 0, message: { role: "assistant", content: "Hello!" }, finish_reason: "stop" }],
      usage: { ...usage, estimated: false },
    });
    assertProviderRequest(0, 256, false);
    const { rows: [call] } = await db.query(
      "SELECT status, reserved_tokens, input_tokens, output_tokens FROM calls WHERE id=$1", [id],
    );
    assert.deepEqual(call, { status: 200, reserved_tokens: 259, input_tokens: 4, output_tokens: 2 });
  });

  await t.test("stream sends role, content, finish, usage and DONE", async () => {
    const response = await request({ stream: true, max_tokens: 1024 });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^text\/event-stream/);
    const id = response.headers.get("x-request-id");
    const frames = (await response.text()).trimEnd().split("\n\n");
    assert.equal(frames.pop(), "data: [DONE]");
    const chunks = frames.map((frame) => {
      assert.ok(frame.startsWith("data: "));
      const chunk = JSON.parse(frame.slice(6));
      assert.equal(chunk.id, "chatcmpl-" + id);
      assert.equal(chunk.object, "chat.completion.chunk");
      assert.equal(chunk.model, model);
      return chunk;
    });
    assert.deepEqual(chunks.map((chunk) => chunk.choices), [
      [{ index: 0, delta: { role: "assistant" }, finish_reason: null }],
      [{ index: 0, delta: { content: "Hel" }, finish_reason: null }],
      [{ index: 0, delta: { content: "lo!" }, finish_reason: null }],
      [{ index: 0, delta: {}, finish_reason: "stop" }],
      [],
    ]);
    assert.deepEqual(chunks.at(-1).usage, { ...usage, estimated: false });
    assertProviderRequest(1, 1024, true);
  });

  await t.test("rejects invalid credentials and current request bounds before dispatch", async () => {
    const before = provider.requests.length;
    const invalidKey = await request({}, "invalid-key");
    assert.equal(invalidKey.status, 401);
    assert.ok(invalidKey.headers.has("x-request-id"));
    assert.deepEqual(await invalidKey.json(), { error: { message: "Invalid, expired, or revoked project key",
      type: "authentication_error", param: null, code: null } });
    // The fixture pins the legacy Inception deployment, which retains these bounds.
    for (const options of [{ messages: [...messages, ...messages] }, { max_tokens: 1025 }]) {
      const response = await request(options);
      assert.equal(response.status, 400);
      assert.ok(response.headers.has("x-request-id"));
      assert.equal(typeof (await response.json()).error.message, "string");
    }
    assert.equal(provider.requests.length, before);
  });

  await t.test("rate limit returns its code, retry delay and request ID", async () => {
    const limitedKey = await projectKey("rate limit", 1);
    const admitted = await request({}, limitedKey);
    assert.equal(admitted.status, 200);
    await admitted.json();
    const before = provider.requests.length;
    const limited = await request({ stream: true }, limitedKey);
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("retry-after"), "60");
    assert.ok(limited.headers.has("x-request-id"));
    assert.deepEqual(await limited.json(), {
      error: { message: "Project request limit per minute reached.", type: "rate_limit_error",
        param: null, code: "project_rate_limit" },
    });
    assert.equal(provider.requests.length, before);
  });
});
