import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { disposableDatabase, importRoute, stubProvider } from "./fixtures.js";

const groq = { provider: "groq", model: "openai/gpt-oss-20b" };
const gemma = { provider: "gemma", model: "gemma-4-e2b" };
const messages = [{ role: "user", content: "Get the fixture color." }];
const fn = { name: "get_color", parameters: { type: "object", properties: {} } };
const tools = [{ type: "function", function: fn }];
const namedChoice = { type: "function", function: { name: fn.name } };
const call = { id: "call_fixture", type: "function", function: { name: fn.name, arguments: "{}" } };
const assistant = { role: "assistant", content: null, tool_calls: [call] };
const result = { role: "tool", tool_call_id: call.id, content: "teal" };

test("complete function calling", { timeout: 180_000 }, async (t) => {
  const { db, url, closeWithDatabase } = await disposableDatabase(t);
  let replyCalls = [call];
  const stub = await stubProvider(t, (body, response) => {
    const wantsCall = body.tool_choice !== "none" && !body.messages.some(({ role }) => role === "tool");
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      choices: [wantsCall
        ? { message: { content: null, tool_calls: replyCalls }, finish_reason: "tool_calls" }
        : { message: { content: "The fixture color is teal." }, finish_reason: "stop" }],
    }));
  });
  const fetch = globalThis.fetch;
  const upstream = t.mock.method(globalThis, "fetch", (input, init) => {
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
  const { encryptProviderKey } = await import("../../lib/provider-credentials.js");
  const { POST } = await importRoute("v1/chat/completions/route.js");
  for (const deployment of [groq, gemma]) {
    await db.query("INSERT INTO provider_credentials(provider,encrypted_key) VALUES ($1,$2)",
      [deployment.provider, encryptProviderKey(deployment.provider, "fixture-key")]);
  }

  const { rows: [project] } = await db.query(
    "INSERT INTO projects(name,routing_models,requests_per_minute) VALUES ('tools',$1,30) RETURNING id",
    [JSON.stringify([gemma, groq])],
  );
  const key = await createKey(db, project.id, 1);
  function request(overrides) {
    return POST(new Request("http://localhost/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({ messages, ...overrides }),
    }));
  }

  await t.test("dispatches a named tool and correlates its result on a second request", async () => {
    const first = await request({ tools, tool_choice: namedChoice, parallel_tool_calls: false });
    assert.equal(first.status, 200);
    const { choices: [choice], usage } = await first.json();
    assert.deepEqual(choice, { index: 0, message: assistant, finish_reason: "tool_calls" });
    assert.ok(usage.prompt_tokens > 20);
    assert.ok(usage.completion_tokens > 0);
    const sent = stub.requests.at(-1).body;
    assert.equal(sent.model, groq.model);
    assert.deepEqual(sent.tools, tools);
    assert.deepEqual(sent.tool_choice, namedChoice);
    assert.equal(sent.parallel_tool_calls, false);

    const history = [...messages, choice.message, result];
    const second = await request({ messages: history, tools, tool_choice: "none" });
    assert.equal(second.status, 200);
    assert.equal((await second.json()).choices[0].message.content, "The fixture color is teal.");
    assert.deepEqual(stub.requests.at(-1).body.messages, history);
    assert.equal(stub.requests.at(-1).body.tool_choice, "none");
  });

  await t.test("accepts auto and required and translates legacy calls and results", async () => {
    for (const tool_choice of ["auto", "required"]) {
      const response = await request({ tools, tool_choice });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).choices[0].finish_reason, "tool_calls");
      assert.equal(stub.requests.at(-1).body.tool_choice, tool_choice);
    }
    const first = await request({ functions: [fn], function_call: { name: fn.name } });
    assert.equal(first.status, 200);
    const { choices: [choice] } = await first.json();
    assert.deepEqual(choice, {
      index: 0, message: { role: "assistant", content: null, function_call: call.function },
      finish_reason: "function_call",
    });
    const done = await request({
      functions: [fn], function_call: "none",
      messages: [...messages, choice.message, { role: "function", name: fn.name, content: "teal" }],
    });
    assert.equal(done.status, 200);
    const [, oldCall, oldResult] = stub.requests.at(-1).body.messages;
    assert.equal(oldCall.tool_calls[0].id, oldResult.tool_call_id);
    assert.equal(oldResult.role, "tool");
  });

  await t.test("rejects bad history, declarations, and unsupported routing before dispatch", async () => {
    const before = upstream.mock.callCount();
    for (const [overrides, param] of [
      [{ messages: [...messages, result] }, "messages"],
      [{ messages: [...messages, assistant, { ...result, tool_call_id: "other" }] }, "messages"],
      [{ messages: [...messages, assistant, result, result] }, "messages"],
      [{ messages: [...messages, assistant] }, "messages"],
      [{ messages: [...messages, { ...assistant, tool_calls: [call, call] }, result] }, "messages"],
      [{ tools: [tools[0], tools[0]] }, "tools"],
      [{ tools: [{ type: "browser_search" }] }, "tools"],
      [{ tools, tool_choice: { type: "function", function: { name: "other" } } }, "tool_choice"],
      [{ tools, model: "gemma:gemma-4-e2b" }, "tools"],
      [{ tools, parallel_tool_calls: true, model: groq.model }, "parallel_tool_calls"],
      [{ tools, functions: [fn] }, "functions"],
    ]) {
      const response = await request(overrides);
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error.param, param);
    }
    assert.equal(upstream.mock.callCount(), before);
  });

  await t.test("rejects malformed, undesignated, and parallel upstream calls", async () => {
    for (const calls of [
      [{ ...call, function: { ...call.function, arguments: "invalid" } }],
      [{ ...call, function: { ...call.function, name: "other" } }],
      [call, { ...call, id: "call_two" }],
    ]) {
      replyCalls = calls;
      const response = await request({ tools, tool_choice: namedChoice, parallel_tool_calls: false });
      assert.equal(response.status, 502);
      assert.equal((await response.json()).error.type, "server_error");
    }
  });
});
