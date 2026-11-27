import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { applyMigrations, disposableDatabase, importRoute, stubProvider } from "./fixtures.js";

test("local agent worker finishes two tools and safely recovers leases", { timeout: 180_000 }, async (t) => {
  const { db, url, closeWithDatabase } = await disposableDatabase(t, { through: 20 });
  await applyMigrations(db, { after: 20 });
  const model = "openai/gpt-oss-20b";
  let holdResponse;
  const stub = await stubProvider(t, (body, response) => {
    const results = body.messages.filter(({ role }) => role === "tool");
    let message = { content: "Done" };
    if (results.length < 2) {
      const name = results.length === 0 ? "uppercase" : "count_characters";
      message = { content: null, tool_calls: [{
        id: "call_" + name, type: "function", function: { name, arguments: JSON.stringify({ text: "Ada" }) },
      }] };
    }
    const send = () => response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      choices: [{ message, finish_reason: message.tool_calls ? "tool_calls" : "stop" }],
      usage: { prompt_tokens: 20, completion_tokens: 5 },
    }));
    if (!holdResponse) send();
    else {
      const hold = holdResponse;
      holdResponse = null;
      hold(send);
    }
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
  const { saveProviderCredential } = await import("../../lib/provider-credentials.js");
  const { defaultWorkspaceId } = await import("../../lib/workspaces.js");
  const { claimAgentRun, workAgentRun } = await import("../../lib/agent-runs.js");
  const { POST } = await importRoute("v1/multi-llm/runs/route.js");
  await saveProviderCredential(db, defaultWorkspaceId, "groq", { key: "provider-fixture" });
  const { rows: [project] } = await db.query(
    "INSERT INTO projects(name,routing_models,requests_per_minute) VALUES ('agent fixture',$1,30) RETURNING id",
    [JSON.stringify([{ provider: "groq", model }])],
  );
  const token = await createKey(db, project.id, 1);
  const input = { prompt: "Use the two tools.", tools: ["uppercase", "count_characters"] };
  function submit(key, overrides = {}, secret = token) {
    return POST(new Request("http://localhost/v1/multi-llm/runs", {
      method: "POST",
      headers: { Authorization: "Bearer " + secret, "Content-Type": "application/json", "Idempotency-Key": key },
      body: JSON.stringify({ ...input, ...overrides }),
    }));
  }
  async function create(key, overrides) {
    const response = await submit(key, overrides);
    assert.equal(response.status, 202);
    return (await response.json()).id;
  }
  async function row(id) {
    return (await db.query("SELECT * FROM agent_runs WHERE id=$1", [id])).rows[0];
  }

  await t.test("authenticates and deduplicates enqueue, then records two tools in order", async () => {
    assert.equal((await submit("invalid", {}, "invalid")).status, 401);
    assert.equal((await submit("unlisted", { tools: ["arbitrary"] })).status, 400);
    const id = await create("two-tools");
    assert.equal(await create("two-tools"), id);
    assert.equal((await submit("two-tools", { prompt: "Different" })).status, 409);
    assert.equal(await workAgentRun(pool), true);
    const completed = await row(id);
    assert.equal(completed.state, "completed");
    assert.equal(completed.result.choices[0].message.content, "Done");
    assert.equal(completed.steps, 3);
    assert.equal(completed.workspace_id, defaultWorkspaceId);
    assert.deepEqual(stub.requests.at(-1).body.messages.filter(({ role }) => role === "tool")
      .map(({ content }) => content), ["ADA", "3"]);
    const { rows } = await db.query(
      "SELECT sequence,kind FROM agent_run_events WHERE run_id=$1 ORDER BY sequence", [id],
    );
    assert.deepEqual(rows.map(({ sequence }) => Number(sequence)), Array.from({ length: rows.length }, (_, index) => index + 1));
    assert.deepEqual(rows.map(({ kind }) => kind), [
      "queued", "claimed", "model_started", "tool_started", "tool_completed",
      "model_started", "tool_started", "tool_completed", "model_started", "completed",
    ]);
  });

  await t.test("bounds tokens, steps and queued wall time", async () => {
    const before = stub.requests.length;
    const tokens = await create("tokens", { max_tokens: 1 });
    await workAgentRun(pool);
    assert.equal((await row(tokens)).error_code, "token_budget_exhausted");
    const wall = await create("wall");
    await db.query("UPDATE agent_runs SET deadline_at=now()-interval '1 second' WHERE id=$1", [wall]);
    await workAgentRun(pool);
    assert.equal((await row(wall)).error_code, "wall_time_exhausted");
    assert.equal(stub.requests.length, before);
    const steps = await create("steps", { max_steps: 1 });
    await workAgentRun(pool);
    assert.equal((await row(steps)).error_code, "step_budget_exhausted");
    assert.equal(stub.requests.length, before + 1);
  });

  await t.test("an older worker cannot persist a tool invocation after its lease is reclaimed", async () => {
    const id = await create("fenced");
    const arrived = new Promise((resolve) => { holdResponse = resolve; });
    const pending = workAgentRun(pool);
    const release = await Promise.race([arrived, pending.then(() => {
      throw new Error("Worker never reached the provider");
    })]);
    try {
      await db.query("UPDATE agent_runs SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [id]);
      const replacement = await claimAgentRun(pool);
      assert.equal(replacement.id, id);
      assert.equal(replacement.lease_epoch, "2");
    } finally {
      release();
      await pending;
    }
    assert.equal((await row(id)).state, "running");
    assert.equal((await db.query("SELECT 1 FROM agent_tool_invocations WHERE run_id=$1", [id])).rowCount, 0);
  });

  await t.test("reclaims expired epochs and fails ambiguous tools without invoking a model", async () => {
    const id = await create("ambiguous");
    const first = await claimAgentRun(pool);
    assert.equal(first.id, id);
    assert.equal(await workAgentRun(pool), false);
    await db.query(
      "INSERT INTO agent_tool_invocations(run_id,step,tool_name,state) VALUES($1,1,'uppercase','started')", [id],
    );
    await db.query("UPDATE agent_runs SET lease_expires_at=now()-interval '1 second' WHERE id=$1", [id]);
    const before = stub.requests.length;
    assert.equal(await workAgentRun(pool), true);
    const recovered = await row(id);
    assert.equal(recovered.lease_epoch, "2");
    assert.equal(recovered.state, "failed");
    assert.equal(recovered.error_code, "ambiguous_tool_execution");
    assert.equal(stub.requests.length, before);
  });
});
