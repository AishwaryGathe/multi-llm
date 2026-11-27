import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import OpenAI from "openai";
import { disposableDatabase, importRoute, stubProvider } from "./fixtures.js";

const model = "groq:openai/gpt-oss-20b";
const messages = [{ role: "user", content: "What is the color?" }];
const assistant = { role: "assistant", content: "Teal ☀️" };
const tool = { type: "function", function: { name: "color", parameters: { type: "object", properties: {} } } };
const toolCall = { id: "call_color", type: "function", function: { name: "color", arguments: "{}" } };

function command(executable, args, cwd) {
  return execFileSync(executable, args, { cwd, encoding: "utf8", timeout: 45_000 });
}

async function installedSDK(t) {
  const folder = await mkdtemp(join(tmpdir(), "multi-llm-js-sdk-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const source = fileURLToPath(new URL("../../../sdk/javascript/", import.meta.url));
  const build = join(folder, "build");
  const consumer = join(folder, "consumer");
  await mkdir(build);
  await mkdir(consumer);
  await Promise.all(["package.json", "package-lock.json", "tsconfig.json", "README.md", "src"]
    .map((name) => cp(join(source, name), join(build, name), { recursive: true })));
  command("npm", ["ci", "--prefer-offline", "--no-audit", "--no-fund"], build);
  const [{ filename }] = JSON.parse(command("npm", ["pack", "--json"], build));
  await writeFile(join(consumer, "package.json"), '{"private":true,"type":"module"}');
  command("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts", join(build, filename)], consumer);
  const entry = join(consumer, "index.mjs");
  await writeFile(entry, 'export { default, APIError } from "@multi-llm/sdk";');
  await writeFile(join(consumer, "consumer.ts"), `
    import MultiLLM, { type ChatCompletionChunk } from "@multi-llm/sdk";
    const client = new MultiLLM({ baseURL: "http://localhost/v1", apiKey: "key" });
    const messages = [{ role: "user", content: "hello" }] as const;
    const complete = await client.chat.completions.create({ messages, response_format: { type: "json_object" } });
    complete.choices[0].message.content;
    const stream = await client.chat.completions.create({ messages, stream: true });
    for await (const chunk of stream) {
      const typed: ChatCompletionChunk = chunk;
      typed.choices[0]?.delta.tool_calls;
    }
    const created = await client.conversations.create();
    await client.conversations.turn(created.id, { expected_revision: 0, message: messages[0] }, { idempotencyKey: "key" });
    // @ts-expect-error A turn requires an idempotency key.
    await client.conversations.turn(created.id, { expected_revision: 0, message: messages[0] });
  `);
  command(process.execPath, [join(build, "node_modules/typescript/bin/tsc"), "--noEmit",
    "--strict", "--module", "NodeNext", "--target", "ES2022", "consumer.ts"], consumer);
  return import(pathToFileURL(entry).href);
}

function reply(body, response) {
  const wantsTool = body.tools && body.tool_choice !== "none" &&
    !body.messages.some(({ role }) => role === "tool");
  const finish_reason = wantsTool ? "tool_calls" : "stop";
  const usage = { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 };
  if (!body.stream) {
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      choices: [{ message: wantsTool ? { content: null, tool_calls: [toolCall] } : assistant, finish_reason }],
      usage,
    }));
    return;
  }
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  const delta = wantsTool ? { tool_calls: [{ index: 0, ...toolCall }] } : { content: assistant.content };
  for (const frame of [{ choices: [{ delta }] }, { choices: [{ delta: {}, finish_reason }], usage }]) {
    response.write("data: " + JSON.stringify(frame) + "\n\n");
  }
  response.end("data: [DONE]\n\n");
}

test("installed JavaScript SDK and official client conformance", { timeout: 180_000 }, async (t) => {
  const { default: MultiLLM, APIError } = await installedSDK(t);
  const { db, url, closeWithDatabase } = await disposableDatabase(t);
  const stub = await stubProvider(t, reply);
  const nativeFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input, options) => {
    assert.equal(input, stub.url);
    return nativeFetch(input, options);
  });
  process.env.DATABASE_URL = url;
  process.env.PROVIDER_CREDENTIALS_KEY = randomBytes(32).toString("hex");
  const { providers } = await import("../../lib/provider-config.js");
  providers.groq.url = stub.url;
  const { pool } = await import("../../lib/db.js");
  closeWithDatabase(pool);
  const { createKey } = await import("../../lib/api-keys.js");
  const { encryptProviderKey } = await import("../../lib/provider-credentials.js");
  const { POST: chat } = await importRoute("v1/chat/completions/route.js");
  const { GET: models } = await importRoute("v1/models/route.js");
  const { GET: retrieve } = await importRoute("v1/models/[...id]/route.js");
  const { POST: create } = await importRoute("v1/multi-llm/conversations/route.js");
  const { GET: get, DELETE: remove } = await importRoute("v1/multi-llm/conversations/[id]/route.js");
  const { GET: list } = await importRoute("v1/multi-llm/conversations/[id]/messages/route.js");
  const { POST: turn } = await importRoute("v1/multi-llm/conversations/[id]/turns/route.js");
  await db.query("INSERT INTO provider_credentials(provider,encrypted_key) VALUES ('groq',$1)",
    [encryptProviderKey("groq", "fixture-key")]);
  const { rows: [project] } = await db.query(
    "INSERT INTO projects(name,routing_models,requests_per_minute) VALUES ('sdk',$1,50) RETURNING id",
    [JSON.stringify([{ provider: "groq", model: "openai/gpt-oss-20b" }])],
  );
  const apiKey = await createKey(db, project.id, 1);
  let loseTurnResponse = false;
  let turnPosts = 0;
  async function gateway(input, init) {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname;
    if (path === "/v1/chat/completions") return chat(request);
    if (path === "/v1/models") return models(request);
    if (path.startsWith("/v1/models/"))
      return retrieve(request, { params: Promise.resolve({ id: [decodeURIComponent(path.split("/").at(-1))] }) });
    if (path === "/v1/multi-llm/conversations") return create(request);
    const match = path.match(/^\/v1\/multi-llm\/conversations\/([^/]+)(?:\/(messages|turns))?$/);
    assert.ok(match, path);
    const context = { params: Promise.resolve({ id: decodeURIComponent(match[1]) }) };
    if (match[2] === "messages") return list(request, context);
    if (match[2] === "turns") {
      turnPosts++;
      const response = await turn(request, context);
      if (!loseTurnResponse) return response;
      loseTurnResponse = false;
      assert.equal(response.status, 200);
      await response.json();
      return new Response(null, { status: 503, headers: { "Retry-After": "0" } });
    }
    return request.method === "DELETE" ? remove(request, context) : get(request, context);
  }
  const options = { apiKey, baseURL: "http://fixture.test/v1", fetch: gateway };
  const multiLlm = new MultiLLM({ ...options, maxRetries: 2 });
  const official = new OpenAI({ ...options, maxRetries: 0 });

  await t.test("both clients handle model IDs, chat, text SSE, and tool SSE", async () => {
    for (const client of [multiLlm, official]) {
      const { data } = await client.models.list();
      assert.equal(data[0].id, model);
      assert.deepEqual(await client.models.retrieve(model), data[0]);
      const completion = await client.chat.completions.create({ model, messages });
      assert.deepEqual(completion.choices[0].message, assistant);
      const toolCompletion = await client.chat.completions.create({ model, messages, tools: [tool] });
      assert.deepEqual(toolCompletion.choices[0].message.tool_calls, [toolCall]);
      for (const options of [{}, { tools: [tool] }]) {
        const stream = await client.chat.completions.create({
          model, messages, stream: true, stream_options: { include_usage: true }, ...options,
        });
        const chunks = [];
        for await (const chunk of stream) chunks.push(chunk);
        assert.equal(chunks[0].choices[0].delta.role, "assistant");
        if (options.tools) assert.deepEqual(chunks[1].choices[0].delta.tool_calls, [{ index: 0, ...toolCall }]);
        else assert.equal(chunks[1].choices[0].delta.content, assistant.content);
        assert.equal(chunks.at(-1).usage.total_tokens, 13);
      }
    }
  });

  await t.test("creates, reads, pages and deletes conversations with replay-safe turn retry", async () => {
    const conversation = await multiLlm.conversations.create();
    assert.deepEqual(await multiLlm.conversations.get(conversation.id), conversation);
    const before = stub.requests.length;
    const posts = turnPosts;
    loseTurnResponse = true;
    const first = await multiLlm.conversations.turn(conversation.id,
      { message: messages[0], expected_revision: 0, tools: [tool] },
      { idempotencyKey: "turn-one", maxRetries: 1 });
    assert.equal(turnPosts, posts + 2);
    assert.equal(stub.requests.length, before + 1);
    assert.equal(first.revision, 1);
    const second = await multiLlm.conversations.turn(conversation.id,
      { expected_revision: 1, tool_results: [{ role: "tool", tool_call_id: toolCall.id, content: "Teal" }] },
      { idempotencyKey: "turn-two" });
    assert.equal(second.revision, 2);
    assert.deepEqual(second.completion.choices[0].message, assistant);
    const page = await multiLlm.conversations.listMessages(conversation.id, { limit: 2 });
    assert.deepEqual(page.messages.map(({ position }) => position), ["0", "1"]);
    assert.equal(page.has_more, true);
    const next = await multiLlm.conversations.listMessages(conversation.id, { after: page.next_cursor });
    assert.deepEqual(next.messages.map(({ position }) => position), ["2", "3"]);
    assert.equal(await multiLlm.conversations.delete(conversation.id), undefined);
    await assert.rejects(multiLlm.conversations.get(conversation.id), (error) =>
      error instanceof APIError && error.status === 404 && Boolean(error.requestId));
  });

  await t.test("safe-read retries honor Retry-After and inference retries default off", async () => {
    let attempts = 0;
    const retrying = new MultiLLM({ ...options, maxRetries: 2, fetch: async () => {
      attempts++;
      return new Response(JSON.stringify({ error: {
        message: "Try later", code: "project_rate_limit", type: "rate_limit_error", param: "model",
      } }), { status: 429, headers: { "Retry-After": "60", "X-Request-Id": "fixture" } });
    } });
    await assert.rejects(retrying.chat.completions.create({ messages }), (error) =>
      error instanceof APIError && error.status === 429 && error.requestId === "fixture" &&
      error.type === "rate_limit_error" && error.param === "model" && error.code === "project_rate_limit");
    assert.equal(attempts, 1);
    await assert.rejects(retrying.models.list({ timeoutMs: 30 }), { code: "timeout", requestId: "fixture" });
    assert.equal(attempts, 2);
    const abort = new AbortController();
    abort.abort();
    await assert.rejects(retrying.models.list({ signal: abort.signal }), { code: "aborted" });
    assert.equal(attempts, 2);
    let reads = 0;
    const transient = new MultiLLM({ ...options, maxRetries: 1, fetch: async () => {
      if (++reads === 1) return new Response(null, { status: 503, headers: { "Retry-After": "0" } });
      return Response.json({ object: "list", data: [] });
    } });
    assert.deepEqual(await transient.models.list(), { object: "list", data: [] });
    assert.equal(reads, 2);
  });

  await t.test("stream parser handles split bytes, errors, truncation and cancellation", async () => {
    const chunk = { object: "chat.completion.chunk", choices: [{ delta: { content: assistant.content } }] };
    const headers = { "content-type": "text/event-stream", "x-request-id": "stream-fixture" };
    let body;
    const streamClient = new MultiLLM({ ...options, fetch: async () => new Response(body, { headers }) });
    function bytes(text) {
      const encoded = new TextEncoder().encode(text);
      return new ReadableStream({
        start(controller) {
          for (const byte of encoded) controller.enqueue(Uint8Array.of(byte));
          controller.close();
        },
      });
    }
    body = bytes(": keepalive\r\ndata: " + JSON.stringify(chunk) + "\r\n\r\ndata: [DONE]\r\n\r\n");
    const completed = [];
    for await (const value of await streamClient.chat.completions.create({ messages, stream: true })) completed.push(value);
    assert.deepEqual(completed, [chunk]);

    for (const [payload, expected] of [
      ["data: " + JSON.stringify(chunk) + "\n\n", "incomplete_stream"],
      ['data: {"error":{"message":"Upstream interrupted","code":"stream_failed"}}\n\n', "stream_failed"],
      ["data: " + "x".repeat(513 * 1024), "invalid_stream"],
    ]) {
      body = typeof payload === "string" && payload.length > 512 * 1024 ? payload : bytes(payload);
      const stream = await streamClient.chat.completions.create({ messages, stream: true });
      await assert.rejects(async () => { for await (const _ of stream) { /* drain */ } },
        { code: expected, requestId: "stream-fixture" });
    }
    const abort = new AbortController();
    let canceled = false;
    body = new ReadableStream({ cancel() { canceled = true; } });
    const streaming = await streamClient.chat.completions.create({ messages, stream: true }, { signal: abort.signal });
    const pending = streaming[Symbol.asyncIterator]().next();
    abort.abort();
    await assert.rejects(pending, { code: "aborted", requestId: "stream-fixture" });
    assert.equal(canceled, true);

    canceled = false;
    body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: " + JSON.stringify(chunk) + "\n\n"));
      },
      cancel() { canceled = true; },
    });
    const early = await streamClient.chat.completions.create({ messages, stream: true });
    for await (const value of early) { assert.deepEqual(value, chunk); break; }
    assert.equal(canceled, true);
  });
});
