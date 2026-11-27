import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { applyMigrations, disposableDatabase, importRoute, stubProvider } from "./fixtures.js";
import { invokeMcpTool, loadMcpTool, saveMcpConnection } from "../../lib/mcp-tools.js";
import { defaultWorkspaceId } from "../../lib/workspaces.js";

const name = "mcp_docs__lookup";
const hostname = "mcp.example.test";
const hosts = new Set([hostname]);
const config = {
  slug: "docs", endpoint: "https://" + hostname + "/mcp",
  tools: {
    lookup: {
      read_only: true,
      remote_name: "lookup_document",
      description: "Look up an approved reference.",
      parameters: {
        type: "object", properties: { title: { type: "string" } },
        required: ["title"], additionalProperties: false,
      },
    },
  },
};

function mockMcp(options = {}) {
  const calls = [];
  return { calls, adapter: {
    hosts,
    resolve: async () => options.addresses ?? [{ address: "8.8.8.8", family: 4 }],
    post: async (request) => {
      assert.equal(request.url.hostname, hostname);
      assert.equal(request.address, "8.8.8.8");
      const input = JSON.parse(request.body);
      calls.push({ ...input, headers: request.headers });
      if (options.redirect) return new Response(null, { status: 302, headers: { Location: "https://127.0.0.1/private" } });
      if (input.method === "notifications/initialized") return new Response(null, { status: 202 });
      let result;
      switch (input.method) {
        case "initialize":
          result = { protocolVersion: "2025-06-18", capabilities: { tools: {} } };
          break;
        case "tools/list":
          result = input.params.cursor ? { tools: [
            { name: options.remote ?? "lookup_document", annotations: options.annotations },
          ] } : { tools: [{ name: "unapproved", annotations: { readOnlyHint: true } }], nextCursor: "page-2" };
          break;
        case "tools/call":
          result = { content: [{ type: "text", text: options.large ? "x".repeat(66000) : "Reference found" }] };
          break;
        default: throw new Error("Unexpected request");
      }
      const message = { jsonrpc: "2.0", id: input.id, result };
      if (input.method === "tools/call")
        return new Response("data: " + JSON.stringify(message) + "\n\n",
          { headers: { "Content-Type": "text/event-stream" } });
      return Response.json(message, { headers: { "Mcp-Session-Id": "fixture-session" } });
    },
  } };
}

test("MCP discovery and calls obey workspace approval and egress policy", { timeout: 180_000 }, async (t) => {
  const { db, url, closeWithDatabase } = await disposableDatabase(t, { through: 22 });
  await applyMigrations(db, { after: 22 });
  process.env.DATABASE_URL = url;
  process.env.PROVIDER_CREDENTIALS_KEY = randomBytes(32).toString("hex");
  process.env.MCP_ALLOWED_HOSTS = hostname;
  const foreign = randomUUID();
  await db.query("INSERT INTO workspaces(id,name) VALUES ($1,'Other')", [foreign]);
  await saveMcpConnection(db, defaultWorkspaceId, config, "default-authorization");
  assert.equal(await loadMcpTool(db, foreign, name), undefined);
  assert.equal(await loadMcpTool(db, defaultWorkspaceId, "mcp_docs__unapproved"), undefined);
  await saveMcpConnection(db, foreign, config, "other-authorization");
  const tool = await loadMcpTool(db, defaultWorkspaceId, name);
  const otherTool = await loadMcpTool(db, foreign, name);
  const args = '{"title":"Fixture"}';
  const signal = () => AbortSignal.timeout(5000);

  await t.test("initializes, discovers approved tools over paginated lists and accepts SSE results", async () => {
    const mock = mockMcp();
    assert.equal(await invokeMcpTool(tool, args, signal(), mock.adapter), "Reference found");
    assert.deepEqual(mock.calls.map(({ method }) => method),
      ["initialize", "notifications/initialized", "tools/list", "tools/list", "tools/call"]);
    assert.equal(mock.calls[0].headers.Authorization, "Bearer default-authorization");
    assert.equal(mock.calls[1].headers["Mcp-Session-Id"], "fixture-session");
    assert.equal(mock.calls[2].headers["MCP-Protocol-Version"], "2025-06-18");
    assert.deepEqual(mock.calls.at(-1).params, { name: "lookup_document", arguments: { title: "Fixture" } });

    const separate = mockMcp();
    await invokeMcpTool(otherTool, args, signal(), separate.adapter);
    assert.equal(separate.calls[0].headers.Authorization, "Bearer other-authorization");
  });

  await t.test("blocks redirects, mixed private DNS, unapproved behavior, and transplanted credentials", async () => {
    for (const [options, expectedCalls, reason] of [
      [{ redirect: true }, 1, /rejected/],
      [{ addresses: [{ address: "8.8.8.8" }, { address: "169.254.169.254" }] }, 0, /disallowed address/],
      [{ remote: "unapproved" }, 4, /not found/],
      [{ annotations: { destructiveHint: true, readOnlyHint: true } }, 4, /conflicts/],
      [{ large: true }, 5, (error) =>
        error.code === "ambiguous_tool_execution" && /exceeded 64 KiB/.test(error.cause.message)],
    ]) {
      const mock = mockMcp(options);
      await assert.rejects(invokeMcpTool(tool, args, signal(), mock.adapter), reason);
      assert.equal(mock.calls.length, expectedCalls);
    }
    const mock = mockMcp();
    await assert.rejects(invokeMcpTool({ ...otherTool, token: tool.token }, args, signal(), mock.adapter));
    await assert.rejects(invokeMcpTool(tool, '{"title":"Fixture","extra":1}', signal(), mock.adapter), /approved schema/);
    await assert.rejects(invokeMcpTool({ ...tool, endpoint: "https://unlisted.example.test/mcp" },
      args, signal(), mock.adapter), /allowlisted/);
    assert.equal(mock.calls.length, 0);
    const unsafe = structuredClone(config);
    unsafe.tools.lookup.read_only = false;
    await assert.rejects(saveMcpConnection(db, defaultWorkspaceId, unsafe, "unsafe"), /read-only/);
  });

  await t.test("the agent registry resolves only approved tools in the run workspace", async () => {
    const model = "openai/gpt-oss-20b";
    const stub = await stubProvider(t, (body, response) => {
      const gotResult = body.messages.some(({ role, content }) => role === "tool" && content === "Reference found");
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        choices: [gotResult ? { message: { content: "Done" }, finish_reason: "stop" } :
          { message: { content: null, tool_calls: [
            { id: "call_mcp", type: "function", function: { name, arguments: args } },
          ] }, finish_reason: "tool_calls" }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }));
    });
    const fetch = globalThis.fetch;
    t.mock.method(globalThis, "fetch", (input, init) => {
      assert.equal(input, stub.url);
      return fetch(input, init);
    });
    const { providers } = await import("../../lib/provider-config.js");
    providers.groq.url = stub.url;
    const { pool } = await import("../../lib/db.js");
    closeWithDatabase(pool);
    const { createKey } = await import("../../lib/api-keys.js");
    const { saveProviderCredential } = await import("../../lib/provider-credentials.js");
    const { workAgentRun } = await import("../../lib/agent-runs.js");
    const { POST } = await importRoute("v1/multi-llm/runs/route.js");
    await saveProviderCredential(db, defaultWorkspaceId, "groq", { key: "model-fixture" });
    const { rows: [project] } = await db.query(
      "INSERT INTO projects(name,routing_models) VALUES ('mcp',$1) RETURNING id",
      [JSON.stringify([{ provider: "groq", model }])],
    );
    const key = await createKey(db, project.id, 1);
    function create(tool) {
      return POST(new Request("http://localhost/v1/multi-llm/runs", {
        method: "POST", headers: { Authorization: "Bearer " + key, "Content-Type": "application/json", "Idempotency-Key": tool },
        body: JSON.stringify({ prompt: "Look up Fixture.", tools: [tool], tool_timeout_ms: 5000 }),
      }));
    }
    const unknown = await create("mcp_docs__unapproved");
    assert.equal(unknown.status, 400);
    assert.equal((await unknown.json()).error.param, "tools");
    const response = await create(name);
    assert.equal(response.status, 202);
    const id = (await response.json()).id;
    const mock = mockMcp();
    assert.equal(await workAgentRun(pool, mock.adapter), true);
    const { rows: [run] } = await db.query("SELECT state,result FROM agent_runs WHERE id=$1", [id]);
    assert.equal(run.state, "completed");
    assert.equal(run.result.choices[0].message.content, "Done");
    assert.equal(mock.calls[0].headers.Authorization, "Bearer default-authorization");
    assert.equal(mock.calls.filter(({ method }) => method === "tools/call").length, 1);
    assert.equal(stub.requests[0].body.tools[0].function.description, config.tools.lookup.description);
  });
});
