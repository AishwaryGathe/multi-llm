import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import OpenAI from "openai";
import { normalizeChatRequest } from "../../lib/chat-request.js";
import { createConversation } from "../../lib/conversations.js";
import { hostedChat } from "../../lib/hosted-chat.js";
import { providers } from "../../lib/provider-config.js";
import { sseData } from "../../lib/sse.js";
import { completionBody, streamCompletion } from "../../lib/stream-response.js";
import { disposableDatabase, importRoute, stubProvider } from "./fixtures.js";
import indexed from "./fixtures/tool-stream.json" with { type: "json" };

const model = "openai/gpt-oss-20b";
const fallback = "openai/gpt-oss-120b";
const messages = [{ role: "user", content: "Look up the fixture." }];
const tool = { name: "lookup", parameters: { type: "object", properties: { key: { type: "string" } } } };
const tools = [{ type: "function", function: tool }];
const call = (id, key) => ({ id, type: "function", function: { name: "lookup", arguments: JSON.stringify({ key }) } });
const calls = [call("call_color", "color"), call("call_size", "size")];
const usage = { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52 };
const singleDeltas = indexed.filter(([delta]) => delta.index === 0);

function event(response, payload) {
  response.write("data: " + JSON.stringify(payload) + "\n\n");
}
function stream(response, deltas, mode) {
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const tool_calls of deltas) event(response, { choices: [{ delta: { tool_calls } }] });
  if (mode === "quota") {
    event(response, { error: { code: "rate_limit_exceeded", message: "Model rate limit" } });
    response.end();
    return;
  }
  event(response, { choices: [{ delta: {}, finish_reason: "tool_calls" }], usage });
  response.end(mode === "truncated" ? undefined : "data: [DONE]\n\n");
}

test("official JavaScript stream accumulator reconstructs multiple indexed calls", async (t) => {
  const stub = await stubProvider(t, (_body, response) => stream(response, indexed));
  t.mock.method(globalThis, "fetch", (input, options) => upstreamFetch(input, options));
  const original = providers.groq.url;
  providers.groq.url = stub.url;
  t.after(() => { providers.groq.url = original; });

  const client = new OpenAI({ apiKey: "fixture", fetch: async (input, init) => {
    const request = new Request(input, init);
    const { data } = normalizeChatRequest(await request.json());
    // Exercise a multi-call provider fixture through the real adapter and wire
    // encoder. The production Groq deployments still permit one call per response.
    data[2].toolConfig.maxCalls = 2;
    return streamCompletion(async (signal, onDelta) => {
      const metadata = { id: "fixture", provider: "groq", model };
      const result = await hostedChat("groq", { key: "fixture" }, data, model, signal,
        (delta) => onDelta(metadata, delta));
      return { ...metadata, result: { ...result, provider: "groq", model }, stream: true };
    }, request.signal, (outcome) => Response.json(completionBody(outcome)));
  } });
  const completion = await client.chat.completions.stream({ model, messages, tools }).finalChatCompletion();
  assert.equal(completion.choices[0].finish_reason, "tool_calls");
  assert.deepEqual(completion.choices[0].message.tool_calls, calls);
});

const upstreamFetch = globalThis.fetch;

test("streamed tools and durable tool turns", { timeout: 180_000 }, async (t) => {
  const { db, url, closeWithDatabase } = await disposableDatabase(t);
  let mode = "success";
  const stub = await stubProvider(t, (body, response) => {
    if (body.stream && mode === "fallback" && body.model === model) {
      response.writeHead(429).end("model rate limit");
      return;
    }
    if (body.stream || mode === "partial-turn") {
      const deltas = mode === "quota" || mode === "partial-turn" ? singleDeltas.slice(0, 1) : singleDeltas;
      stream(response, deltas, mode === "partial-turn" ? "truncated" : mode);
      return;
    }
    const finished = body.messages.some(({ role }) => role === "tool");
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      choices: [finished ? { message: { content: "Done" }, finish_reason: "stop" } :
        { message: { content: null, tool_calls: [calls[0]] }, finish_reason: "tool_calls" }],
      usage,
    }));
  });
  t.mock.method(globalThis, "fetch", (input, init) => {
    assert.equal(input, stub.url);
    return upstreamFetch(input, init);
  });

  process.env.DATABASE_URL = url;
  process.env.PROVIDER_CREDENTIALS_KEY = randomBytes(32).toString("hex");
  providers.groq.url = stub.url;
  const { pool } = await import("../../lib/db.js");
  closeWithDatabase(pool);
  const { createKey } = await import("../../lib/api-keys.js");
  const { encryptProviderKey } = await import("../../lib/provider-credentials.js");
  const { POST: chat } = await importRoute("v1/chat/completions/route.js");
  const { POST: turn } = await importRoute("v1/multi-llm/conversations/[id]/turns/route.js");
  await db.query("INSERT INTO provider_credentials(provider,encrypted_key) VALUES ($1,$2)",
    ["groq", encryptProviderKey("groq", "fixture-key")]);
  const { rows: [project] } = await db.query(
    "INSERT INTO projects(name,routing_models,requests_per_minute) VALUES ('tools',$1,30) RETURNING id",
    [JSON.stringify([model, fallback].map((model) => ({ provider: "groq", model })))],
  );
  const key = await createKey(db, project.id, 1);

  function request(path, body, idempotencyKey) {
    return new Request("http://localhost/v1/" + path, {
      method: "POST", body: JSON.stringify(body),
      headers: { "content-type": "application/json", Authorization: "Bearer " + key,
        ...(idempotencyKey && { "Idempotency-Key": idempotencyKey }) },
    });
  }
  function complete(options = {}) {
    return chat(request("chat/completions", { messages, tools, stream: true, ...options }));
  }
  function submit(id, idempotencyKey, body) {
    return turn(request("multi-llm/conversations/" + id + "/turns", body, idempotencyKey),
      { params: Promise.resolve({ id }) });
  }
  async function events(response) {
    assert.equal(response.status, 200);
    const values = [];
    for await (const data of sseData(response.body)) values.push(data === "[DONE]" ? data : JSON.parse(data));
    return values;
  }
  async function stored(id) {
    const { rows } = await db.query(
      "SELECT message FROM conversation_messages WHERE conversation_id=$1 ORDER BY position", [id],
    );
    return rows.map(({ message }) => message);
  }

  await t.test("relays modern indexed deltas and legacy function deltas", async () => {
    const chunks = await events(await complete({ parallel_tool_calls: false, stream_options: { include_usage: true } }));
    assert.equal(chunks[0].choices[0].delta.role, "assistant");
    assert.deepEqual(chunks.slice(1, 3).map((chunk) => chunk.choices[0].delta.tool_calls), singleDeltas);
    assert.equal(chunks[3].choices[0].finish_reason, "tool_calls");
    assert.deepEqual(chunks[4].usage, { ...usage, estimated: false });
    assert.equal(chunks[5], "[DONE]");
    const legacy = await events(await complete({ tools: undefined, functions: [tool], function_call: "auto" }));
    assert.equal(legacy[1].choices[0].delta.function_call.name, "lookup");
    assert.equal(legacy[3].choices[0].finish_reason, "function_call");
  });

  await t.test("falls back before output but stops after the first tool delta", async () => {
    let before = stub.requests.length;
    mode = "fallback";
    assert.equal((await events(await complete())).at(-1), "[DONE]");
    assert.deepEqual(stub.requests.slice(before).map(({ body }) => body.model), [model, fallback]);
    await db.query("DELETE FROM provider_cooldowns");
    before = stub.requests.length;
    mode = "quota";
    const chunks = await events(await complete());
    assert.equal(chunks[1].choices[0].delta.tool_calls[0].id, calls[0].id);
    assert.equal(chunks.length, 3);
    assert.ok(chunks[2].error);
    assert.equal(stub.requests.length, before + 1);
    await db.query("DELETE FROM provider_cooldowns");

    mode = "truncated";
    const truncated = await events(await complete());
    assert.ok(truncated.at(-1).error);
    assert.ok(!truncated.includes("[DONE]"));
    mode = "success";
  });

  await t.test("persists assistant calls and accepts a correlated batch of tool results", async () => {
    const { id } = await createConversation(db, project.id);
    const first = await submit(id, "call", { expected_revision: 0, message: messages[0], tools });
    assert.equal(first.status, 200);
    const { completion } = await first.json();
    const assistant = completion.choices[0].message;
    assert.deepEqual(assistant.tool_calls, [calls[0]]);
    assert.deepEqual(await stored(id), [messages[0], assistant]);

    // Represent a stored multi-call response to exercise batched correlation.
    const multi = { ...assistant, tool_calls: calls };
    await db.query("UPDATE conversation_messages SET message=$2 WHERE conversation_id=$1 AND position=1", [id, multi]);
    const results = [
      { role: "tool", tool_call_id: calls[1].id, content: "small" },
      { role: "tool", tool_call_id: calls[0].id, content: "teal" },
    ];
    const before = stub.requests.length;
    for (const bad of [[results[0]], [results[0], results[0]], [{ ...results[0], tool_call_id: "unknown" }, results[1]]]) {
      assert.equal((await submit(id, "bad-" + randomBytes(4).toString("hex"),
        { expected_revision: 1, tool_results: bad, tools })).status, 400);
    }
    assert.equal(stub.requests.length, before);
    const body = { expected_revision: 1, tool_results: results, tools, tool_choice: "none" };
    const result = await submit(id, "results", body);
    assert.equal(result.status, 200);
    const payload = await result.json();
    assert.equal(payload.revision, 2);
    assert.deepEqual(stub.requests.at(-1).body.messages, [messages[0], multi, ...results]);
    assert.deepEqual(await stored(id), [messages[0], multi, ...results, { role: "assistant", content: "Done" }]);
    assert.deepEqual(await (await submit(id, "results", body)).json(), payload);
    assert.equal(stub.requests.length, before + 1);
  });

  await t.test("never commits a partial upstream tool stream to stored history", async () => {
    const { id } = await createConversation(db, project.id);
    mode = "partial-turn";
    const response = await submit(id, "partial", { expected_revision: 0, message: messages[0], tools });
    assert.equal(response.status, 502);
    const { rows: [conversation] } = await db.query("SELECT revision FROM conversations WHERE id=$1", [id]);
    assert.equal(conversation.revision, "0");
    assert.deepEqual(await stored(id), []);
    const { rows: [pending] } = await db.query("SELECT state,result FROM conversation_turns WHERE conversation_id=$1", [id]);
    assert.deepEqual(pending, { state: "failed", result: null });
  });
});
