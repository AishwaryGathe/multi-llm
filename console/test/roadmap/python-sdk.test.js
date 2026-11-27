import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { disposableDatabase, importRoute, stubProvider } from "./fixtures.js";

const run = promisify(execFile);
const source = fileURLToPath(new URL("../../../sdk/python/", import.meta.url));

async function installWheel(t) {
  const folder = await mkdtemp(join(tmpdir(), "multi-llm-python-sdk-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const build = join(folder, "build");
  const wheels = join(folder, "wheel");
  await mkdir(build);
  await Promise.all(["pyproject.toml", "README.md", "src"].map((name) =>
    cp(join(source, name), join(build, name), { recursive: true })));
  const environment = join(folder, "venv");
  await run(process.env.PYTHON ?? "python3", ["-m", "venv", environment], { timeout: 45_000 });
  const python = join(environment, "bin", "python");
  const pip = (...args) => run(python, ["-m", "pip", "--disable-pip-version-check", ...args],
    { cwd: folder, timeout: 90_000 });
  await pip("wheel", "--no-deps", "--wheel-dir", wheels, build);
  const [wheel] = (await readdir(wheels)).filter((name) => name.endsWith(".whl"));
  assert.ok(wheel);
  await pip("install", join(wheels, wheel), "openai==2.26.0");
  return { python, folder };
}

async function gatewayServer(t, handle) {
  const server = createServer(async (incoming, outgoing) => {
    const controller = new AbortController();
    outgoing.once("close", () => {
      if (!outgoing.writableEnded) controller.abort();
    });
    try {
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const request = new Request("http://fixture.test" + incoming.url, {
        method: incoming.method,
        headers: incoming.headers,
        ...(chunks.length && { body: Buffer.concat(chunks) }),
        signal: controller.signal,
      });
      const response = await handle(request);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.flushHeaders();
      if (response.body) {
        const reader = response.body.getReader();
        const cancel = () => { void reader.cancel().catch(() => {}); };
        controller.signal.addEventListener("abort", cancel, { once: true });
        try {
          while (!controller.signal.aborted) {
            const { done, value } = await reader.read();
            if (done) break;
            outgoing.write(value);
          }
        } finally {
          controller.signal.removeEventListener("abort", cancel);
          if (controller.signal.aborted) await reader.cancel().catch(() => {});
          reader.releaseLock();
        }
      }
      outgoing.end();
    } catch (error) {
      if (!outgoing.headersSent) outgoing.writeHead(500);
      outgoing.end(error.message);
    }
  });
  server.listen(0, "127.0.0.1");
  t.after(async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  });
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port + "/v1";
}

test("installed Python wheel and official client conformance", { timeout: 240_000 }, async (t) => {
  const { python, folder } = await installWheel(t);
  const { db, url, closeWithDatabase } = await disposableDatabase(t);
  const toolCall = { id: "call_color", type: "function", function: { name: "color", arguments: "{}" } };
  const usage = { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 };
  const content = "Teal ☀️";
  let releasedStreams = 0;
  const stub = await stubProvider(t, (body, response) => {
    const wantsTool = body.tools && !body.messages.some(({ role }) => role === "tool");
    const finish_reason = wantsTool ? "tool_calls" : "stop";
    if (!body.stream) {
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        choices: [{ message: wantsTool ? { content: null, tool_calls: [toolCall] } : { content }, finish_reason }],
        usage,
      }));
      return;
    }
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const delta = wantsTool ? { tool_calls: [{ index: 0, ...toolCall }] } : { content };
    response.write("data: " + JSON.stringify({ choices: [{ delta }] }) + "\n\n");
    if (body.messages.at(-1).content === "hold-stream") {
      response.once("close", () => { releasedStreams++; });
      return;
    }
    response.write("data: " + JSON.stringify({ choices: [{ delta: {}, finish_reason }], usage }) + "\n\n");
    response.end("data: [DONE]\n\n");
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
    "INSERT INTO projects(name,routing_models,requests_per_minute,concurrent_requests) VALUES ('python',$1,50,3) RETURNING id",
    [JSON.stringify([{ provider: "groq", model: "openai/gpt-oss-20b" }])],
  );
  const token = await createKey(db, project.id, 1);
  let replayAttempts = 0;
  const baseURL = await gatewayServer(t, async (request) => {
    const path = new URL(request.url).pathname;
    if (path === "/v1/chat/completions") return chat(request);
    if (path === "/v1/models") return models(request);
    if (path.startsWith("/v1/models/")) {
      const id = path.slice("/v1/models/".length).split("/").map(decodeURIComponent);
      return retrieve(request, { params: Promise.resolve({ id }) });
    }
    if (path === "/v1/multi-llm/conversations") return create(request);
    const match = path.match(/^\/v1\/multi-llm\/conversations\/([^/]+)(?:\/(messages|turns))?$/);
    assert.ok(match, path);
    const context = { params: Promise.resolve({ id: match[1] }) };
    if (match[2] === "messages") return list(request, context);
    if (match[2] === "turns") {
      const before = stub.requests.length;
      const response = await turn(request, context);
      if (request.headers.get("idempotency-key") === "turn-one") {
        assert.equal(response.status, 200);
        if (++replayAttempts === 1) {
          assert.equal(stub.requests.length, before + 1);
          await response.json();
          return new Response(null, { status: 503, headers: { "Retry-After": "0" } });
        }
        assert.equal(stub.requests.length, before);
      }
      return response;
    }
    return request.method === "DELETE" ? remove(request, context) : get(request, context);
  });

  try {
    const result = await run(python, ["-I", join(source, "tests", "protocol.py")], {
      cwd: folder, timeout: 45_000,
      env: { ...process.env, FIXTURE_URL: baseURL, FIXTURE_TOKEN: token, NO_PROXY: "127.0.0.1" },
    });
    t.diagnostic(result.stderr.trim());
  } catch (error) {
    assert.fail(error.stderr || error.message);
  }
  assert.equal(replayAttempts, 2);
  const deadline = Date.now() + 3000;
  while (releasedStreams < 2 && Date.now() < deadline) await setTimeout(20);
  assert.equal(releasedStreams, 2);
});
