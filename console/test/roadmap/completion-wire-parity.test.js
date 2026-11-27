import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { sseData } from "../../lib/sse.js";
import { disposableDatabase, importRoute, stubProvider } from "./fixtures.js";
import fixture from "./fixtures/openai-chat.json" with { type: "json" };

const provider = "inception";
const model = "mercury-3";

test("public completion wire parity", { timeout: 180_000 }, async (t) => {
  const { db, url, closeWithDatabase } = await disposableDatabase(t);
  let upstreamMode = "success";
  let upstreamClosed;
  const stub = await stubProvider(t, (body, response) => {
    if (!body.stream) {
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        choices: [{ message: { content: fixture.content }, finish_reason: "max_tokens" }],
        usage: fixture.usage,
      }));
      return;
    }
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const delta = { choices: [{ delta: { content: fixture.content } }] };
    response.write("data: " + JSON.stringify(delta) + "\r\n\r\n");
    if (upstreamMode === "cancel") {
      response.once("close", upstreamClosed);
      return;
    }
    if (upstreamMode === "early-close") {
      response.end();
      return;
    }
    response.end("data: " + JSON.stringify({
      choices: [{ delta: {}, finish_reason: "max_tokens" }], usage: fixture.usage,
    }) + "\r\n\r\ndata: [DONE]\r\n\r\n");
  });
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input, init) => {
    assert.equal(input, stub.url);
    const response = await fetch(input, init);
    if (!response.headers.get("content-type")?.startsWith("text/event-stream")) return response;
    // Force CRLF separators and multibyte text across chunk boundaries.
    const body = response.body.pipeThrough(new TransformStream({
      transform(chunk, controller) {
        for (const byte of chunk) controller.enqueue(Uint8Array.of(byte));
      },
    }));
    return new Response(body, { status: response.status, headers: response.headers });
  });

  process.env.DATABASE_URL = url;
  process.env.PROVIDER_CREDENTIALS_KEY = randomBytes(32).toString("hex");
  const { providers } = await import("../../lib/provider-config.js");
  providers[provider].url = stub.url;
  const { pool } = await import("../../lib/db.js");
  closeWithDatabase(pool);
  const { createKey } = await import("../../lib/api-keys.js");
  const { encryptProviderKey } = await import("../../lib/provider-credentials.js");
  const { POST } = await importRoute("v1/chat/completions/route.js");
  await db.query("INSERT INTO provider_credentials(provider, encrypted_key) VALUES ($1, $2)",
    [provider, encryptProviderKey(provider, "fixture-key")]);
  const { rows: [project] } = await db.query(
    "INSERT INTO projects(name, requests_per_minute, concurrent_requests, routing_models) VALUES ($1, 30, 1, $2) RETURNING id",
    ["completion wire parity", JSON.stringify([{ provider, model }])],
  );
  const key = await createKey(db, project.id, 1);
  await db.query(`
    CREATE TABLE fixture_finalizations (call_id uuid PRIMARY KEY, count integer NOT NULL);
    CREATE FUNCTION fixture_count_finalization() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      INSERT INTO fixture_finalizations(call_id, count) VALUES (NEW.id, 1)
        ON CONFLICT (call_id) DO UPDATE SET count = fixture_finalizations.count + 1;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER fixture_finalize_call AFTER UPDATE OF status ON calls
      FOR EACH ROW EXECUTE FUNCTION fixture_count_finalization();
  `);

  function request(options, signal) {
    return POST(new Request("http://localhost/v1/chat/completions", {
      method: "POST", signal,
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({ messages: fixture.messages, ...options }),
    }));
  }

  async function finalization(id) {
    const { rows: [row] } = await db.query(
      "SELECT status, reserved_tokens, count FROM calls JOIN fixture_finalizations ON call_id=id WHERE id=$1",
      [id],
    );
    return row;
  }

  async function frames(response) {
    const result = [];
    for await (const data of sseData(response.body)) {
      result.push(data === "[DONE]" ? data : JSON.parse(data));
    }
    return result;
  }

  await t.test("preserves stable chunk metadata across byte-fragmented SSE", async () => {
    const response = await request({ n: 1, stream: true, stream_options: { include_usage: true } });
    assert.equal(response.status, 200);
    const id = response.headers.get("x-request-id");
    const events = await frames(response);
    assert.equal(events.pop(), "[DONE]");
    const created = events[0].created;
    assert.ok(Number.isInteger(created));
    const metadata = { id: "chatcmpl-" + id, object: "chat.completion.chunk", created, model, provider };
    assert.deepEqual(events, [
      { ...metadata, choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }], usage: null },
      { ...metadata, choices: [{ index: 0, delta: { content: fixture.content }, finish_reason: null }], usage: null },
      { ...metadata, choices: [{ index: 0, delta: {}, finish_reason: fixture.finishReason }], usage: null },
      { ...metadata, choices: [], usage: fixture.usage },
    ]);
    assert.deepEqual(await finalization(id), { status: 200, reserved_tokens: 259, count: 1 });
  });

  await t.test("omits usage when disabled and retains the legacy default", async () => {
    for (const [options, includeUsage] of [
      [{}, true],
      [{ stream_options: { include_usage: false } }, false],
      [{ stream_options: {} }, false],
    ]) {
      const response = await request({ stream: true, ...options });
      assert.equal(response.status, 200);
      const events = await frames(response);
      assert.equal(events.pop(), "[DONE]");
      assert.equal(events.some((event) => Object.hasOwn(event, "usage")), includeUsage);
      assert.equal(events.length, includeUsage ? 4 : 3);
    }
    const response = await request({ n: 1 });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.choices[0].finish_reason, fixture.finishReason);
    assert.deepEqual(result.usage, fixture.usage);
  });

  await t.test("returns JSON preflight errors without claiming capacity", async () => {
    const count = stub.requests.length;
    for (const options of [
      { stream_options: { include_usage: true } },
      { stream: true, stream_options: { include_usage: "yes" } },
      { stream: true, stream_options: { unknown: true } },
    ]) {
      const response = await request(options);
      assert.equal(response.status, 400);
      assert.match(response.headers.get("content-type"), /^application\/json/);
      assert.deepEqual(await response.json(), fixture.preflightError);
      assert.deepEqual(await finalization(response.headers.get("x-request-id")),
        { status: 400, reserved_tokens: null, count: 1 });
    }
    const multiple = await request({ n: 2 });
    assert.equal(multiple.status, 400);
    assert.equal((await multiple.json()).error.param, "n");
    assert.equal(stub.requests.length, count);
  });

  await t.test("emits an error frame and closes an incomplete stream", async () => {
    upstreamMode = "early-close";
    const response = await request({ stream: true, stream_options: { include_usage: true } });
    assert.equal(response.status, 200);
    const events = await frames(response);
    assert.equal(events.length, 3);
    assert.equal(events[1].choices[0].delta.content, fixture.content);
    assert.deepEqual(events[2], fixture.interruptedError);
    assert.deepEqual(await finalization(response.headers.get("x-request-id")),
      { status: 502, reserved_tokens: 259, count: 1 });
  });

  await t.test("cancels the upstream and releases project concurrency once", async () => {
    upstreamMode = "cancel";
    const closed = new Promise((resolve) => { upstreamClosed = resolve; });
    const controller = new AbortController();
    const response = await request({ stream: true }, controller.signal);
    assert.equal(response.status, 200);
    const id = response.headers.get("x-request-id");
    const reader = response.body.getReader();
    assert.equal((await reader.read()).done, false);
    controller.abort();
    await reader.cancel().catch(() => {});

    const timeout = AbortSignal.timeout(3000);
    await Promise.race([closed, setTimeout(3000, undefined, { ref: false }).then(() => {
      throw new Error("Upstream connection stayed open after cancellation");
    })]);
    let call;
    while (!(call = await finalization(id))) await setTimeout(10, undefined, { signal: timeout });
    assert.deepEqual(call, { status: 499, reserved_tokens: 259, count: 1 });
    upstreamMode = "success";
    const next = await request({});
    assert.equal(next.status, 200);
    await next.json();
  });
});
