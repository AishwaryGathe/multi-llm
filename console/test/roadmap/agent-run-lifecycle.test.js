import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { disposableDatabase, importRoute, stubProvider } from "./fixtures.js";

test("agent run lifecycle is scoped, resumable and cancellation is fenced", { timeout: 180_000 }, async (t) => {
  const { db, url, closeWithDatabase } = await disposableDatabase(t);
  const model = "openai/gpt-oss-20b";
  let hold;
  const stub = await stubProvider(t, (_body, response) => {
    const send = () => response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      choices: [{ message: { content: "Done" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 2 },
    }));
    if (!hold) send();
    else {
      const ready = hold;
      hold = null;
      ready(send);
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
  const { workAgentRun } = await import("../../lib/agent-runs.js");
  const { POST: create } = await importRoute("v1/multi-llm/runs/route.js");
  const { GET: get } = await importRoute("v1/multi-llm/runs/[id]/route.js");
  const { GET: events } = await importRoute("v1/multi-llm/runs/[id]/events/route.js");
  const { POST: cancel } = await importRoute("v1/multi-llm/runs/[id]/cancel/route.js");
  await saveProviderCredential(db, defaultWorkspaceId, "groq", { key: "fixture" });

  const otherWorkspace = randomUUID();
  await db.query("INSERT INTO workspaces(id,name) VALUES ($1,'Foreign')", [otherWorkspace]);
  async function keyFor(workspaceId) {
    const { rows: [project] } = await db.query(
      "INSERT INTO projects(workspace_id,name,routing_models,requests_per_minute) VALUES ($1,'Fixture',$2,30) RETURNING id",
      [workspaceId, JSON.stringify([{ provider: "groq", model }])],
    );
    return createKey(db, project.id, 1, workspaceId);
  }
  const key = await keyFor(defaultWorkspaceId);
  const otherProjectKey = await keyFor(defaultWorkspaceId);
  const foreignKey = await keyFor(otherWorkspace);
  const base = "http://localhost/v1/multi-llm/runs";
  async function submit(idempotencyKey) {
    const response = await create(new Request(base, {
      method: "POST", headers: {
        Authorization: "Bearer " + key, "Content-Type": "application/json", "Idempotency-Key": idempotencyKey,
      }, body: JSON.stringify({ prompt: "Return a short answer." }),
    }));
    assert.equal(response.status, 202);
    return (await response.json()).id;
  }
  function invoke(handler, id, suffix = "", token = key) {
    return handler(new Request(base + "/" + id + suffix, {
      method: suffix === "/cancel" ? "POST" : "GET",
      headers: token ? { Authorization: "Bearer " + token } : {},
    }), { params: Promise.resolve({ id }) });
  }

  await t.test("requires project ownership and omits run internals", async () => {
    const id = await submit("scope");
    for (const [handler, suffix] of [[get, ""], [events, "/events"], [cancel, "/cancel"]]) {
      for (const badKey of [otherProjectKey, foreignKey]) {
        const response = await invoke(handler, id, suffix, badKey);
        assert.equal(response.status, 404);
        assert.equal((await response.json()).error.message, "Agent run not found");
      }
      assert.equal((await invoke(handler, "invalid", suffix)).status, 404);
      assert.equal((await invoke(handler, id, suffix, null)).status, 401);
    }
    const response = await invoke(get, id);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const status = await response.json();
    assert.equal(status.state, "queued");
    assert.deepEqual(Object.keys(status).sort(),
      ["created_at", "deadline_at", "error_code", "id", "result", "state", "steps", "tokens_used"]);
    assert.equal((await (await invoke(cancel, id, "/cancel")).json()).state, "canceled");
    assert.equal(await workAgentRun(pool), false);
  });

  await t.test("resumes event polling and cancels an active run exactly once", async () => {
    const id = await submit("race");
    const ready = new Promise((resolve) => { hold = resolve; });
    const pending = workAgentRun(pool);
    const release = await Promise.race([ready, pending.then(() => { throw new Error("Run never reached upstream"); })]);
    let first, second;
    try {
      first = await (await invoke(events, id, "/events?limit=2")).json();
      assert.deepEqual(first.events.map(({ sequence }) => sequence), ["1", "2"]);
      assert.equal(first.has_more, true);
      second = await (await invoke(events, id, "/events?limit=2&after=" + first.next_cursor)).json();
      assert.equal(second.has_more, false);
      assert.equal(second.next_cursor, "3");
      const empty = await (await invoke(events, id, "/events?after=3")).json();
      assert.deepEqual(empty, { events: [], next_cursor: "3", has_more: false });

      const attempts = await Promise.all([
        invoke(cancel, id, "/cancel"),
        invoke(cancel, id, "/cancel"),
      ]);
      for (const response of attempts) {
        assert.equal(response.status, 200);
        assert.equal((await response.json()).state, "canceled");
      }
    } finally {
      release();
      await pending;
    }
    const last = await (await invoke(events, id, "/events?after=" + second.next_cursor)).json();
    const all = [...first.events, ...second.events, ...last.events];
    assert.deepEqual(all.map(({ sequence, kind }) => [sequence, kind]), [
      ["1", "queued"], ["2", "claimed"], ["3", "model_started"], ["4", "canceled"],
    ]);
    const status = await (await invoke(get, id)).json();
    assert.equal(status.state, "canceled");
    assert.equal(status.result, null);
    assert.equal(status.error_code, null);
    const { rows: [lease] } = await db.query("SELECT lease_epoch,lease_expires_at FROM agent_runs WHERE id=$1", [id]);
    assert.deepEqual(lease, { lease_epoch: "2", lease_expires_at: null });
  });

  await t.test("preserves a completion that won the race and rejects malformed pages", async () => {
    const id = await submit("completed");
    assert.equal(await workAgentRun(pool), true);
    const result = await (await invoke(get, id)).json();
    assert.equal(result.state, "completed");
    assert.equal(result.result.choices[0].message.content, "Done");
    assert.deepEqual(await (await invoke(cancel, id, "/cancel")).json(), result);
    const page = await (await invoke(events, id, "/events")).json();
    assert.deepEqual(page.events.map(({ kind }) => kind), ["queued", "claimed", "model_started", "completed"]);
    for (const [query, field] of [
      ["?after=9223372036854775808", "after"], ["?after=1&after=2", "after"],
      ["?limit=0", "limit"], ["?limit=1&limit=2", "limit"],
    ]) {
      const response = await invoke(events, id, "/events" + query);
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error.param, field);
    }
  });
});
