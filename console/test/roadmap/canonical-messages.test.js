import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { disposableDatabase, importRoute, stubProvider } from "./fixtures.js";

const groq = { provider: "groq", model: "openai/gpt-oss-20b" };
const gemma = { provider: "gemma", model: "gemma-4-e2b" };
const inception = { provider: "inception", model: "mercury-3" };
const history = [
  { role: "system", content: "Answer briefly." },
  { role: "user", content: "My name is Ada." },
  { role: "assistant", content: "Hello, Ada." },
  { role: "user", content: [{ type: "text", text: "What is " }, { type: "text", text: "my name?" }] },
];

test("canonical public chat requests", { timeout: 180_000 }, async (t) => {
  const { db, url, closeWithDatabase } = await disposableDatabase(t);
  let quota = false;
  const stub = await stubProvider(t, (body, response) => {
    if (quota) {
      response.writeHead(429).end("rate limit");
    } else if (body.stream) {
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.end('data: {"choices":[{"delta":{"content":"Ada"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    } else {
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        choices: [{ message: { content: "Ada" }, finish_reason: "stop" }],
      }));
    }
  });
  const fetch = globalThis.fetch;
  const upstreams = [];
  t.mock.method(globalThis, "fetch", (input, init) => {
    upstreams.push(input);
    assert.equal(input, stub.url, "fixture must only call the local provider");
    return fetch(input, init);
  });
  process.env.DATABASE_URL = url;
  process.env.PROVIDER_CREDENTIALS_KEY = randomBytes(32).toString("hex");
  const { providers } = await import("../../lib/provider-config.js");
  providers.groq.url = stub.url;
  const { pool } = await import("../../lib/db.js");
  closeWithDatabase(pool);
  const { createKey } = await import("../../lib/api-keys.js");
  const { encryptProviderKey } = await import("../../lib/provider-credentials.js");
  const { POST } = await importRoute("v1/chat/completions/route.js");
  for (const { provider } of [gemma, inception, groq]) {
    await db.query("INSERT INTO provider_credentials(provider, encrypted_key) VALUES ($1, $2)",
      [provider, encryptProviderKey(provider, "fixture-key")]);
  }

  async function project(routes, budget = null) {
    const { rows: [row] } = await db.query(
      "INSERT INTO projects(name, routing_models, monthly_token_budget) VALUES ($1, $2, $3) RETURNING id",
      ["canonical fixture", JSON.stringify(routes), budget],
    );
    const key = await createKey(db, row.id, 1);
    return (body) => POST(new Request("http://localhost/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }));
  }

  await t.test("forwards ordered history and 2048 tokens in complete and SSE requests", async () => {
    const request = await project([gemma, groq]);
    for (const stream of [false, true]) {
      const tokenField = stream ? "max_tokens" : "max_completion_tokens";
      const response = await request({ messages: history, [tokenField]: 2048, stream });
      assert.equal(response.status, 200);
      if (stream) {
        const text = await response.text();
        assert.match(text, /"content":"Ada"/);
        assert.match(text, /data: \[DONE\]/);
      } else {
        assert.equal((await response.json()).choices[0].message.content, "Ada");
      }
      assert.deepEqual(stub.requests.at(-1).body, {
        model: groq.model,
        messages: [...history.slice(0, -1), { role: "user", content: "What is my name?" }],
        max_completion_tokens: 2048,
        reasoning_effort: "low",
        stream,
      });
      const id = response.headers.get("x-request-id");
      const { rows: [call] } = await db.query(
        "SELECT reserved_tokens,input_tokens FROM calls WHERE id=$1", [id],
      );
      assert.equal(call.reserved_tokens, 2048 + call.input_tokens);
      assert.ok(call.input_tokens > 32);
    }
    assert.deepEqual(upstreams, [stub.url, stub.url]);
  });

  await t.test("rejects incompatible, unauthorized and malformed requests before dispatch", async () => {
    const request = await project([gemma, groq]);
    const onlyLegacy = await project([gemma]);
    const short = [{ role: "user", content: "Hello" }];
    const count = upstreams.length;
    for (const [send, body, param] of [
      [request, { model: "gemma:gemma-4-e2b", messages: short, max_tokens: 2048 }, "max_tokens"],
      [onlyLegacy, { messages: history }, "messages"],
      [onlyLegacy, { model: groq.model, messages: short }, "model"],
      [request, { messages: short, max_tokens: 64, max_completion_tokens: 64 }, "max_completion_tokens"],
      [request, { messages: [{ role: "tool", content: "result" }] }, "messages"],
      [request, { messages: short, max_completion_tokens: 65537 }, "max_completion_tokens"],
    ]) {
      const response = await send(body);
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error.param, param);
    }
    const limited = await project([groq], 2048);
    const response = await limited({ messages: history, max_completion_tokens: 2048 });
    assert.equal(response.status, 429);
    assert.equal((await response.json()).error.code, "project_token_budget");
    assert.equal(upstreams.length, count);
  });

  await t.test("provider quota does not send an expanded request to an incompatible fallback", async () => {
    const request = await project([groq, inception]);
    const count = upstreams.length;
    quota = true;
    const response = await request({ messages: history, max_completion_tokens: 2048 });
    assert.equal(response.status, 503);
    assert.equal(upstreams.length, count + 1);
    const { rows } = await db.query(
      "SELECT provider,outcome FROM call_attempts WHERE call_id=$1 ORDER BY attempt_no",
      [response.headers.get("x-request-id")],
    );
    assert.deepEqual(rows, [
      { provider: "groq", outcome: "failed" },
      { provider: "inception", outcome: "skipped" },
    ]);
  });
});
