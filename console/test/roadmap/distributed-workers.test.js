import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { applyMigrations, disposableDatabase, importRoute, stubProvider } from "./fixtures.js";

const model = "openai/gpt-oss-20b";

async function until(find, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await find();
    if (value) return value;
    await sleep(50);
  } while (Date.now() < deadline);
  assert.fail("Timed out waiting for fixture state");
}

test("private distributed inference through the public completions route", { timeout: 120_000 }, async (t) => {
  const { db, url, closeWithDatabase } = await disposableDatabase(t, { through: 23 });
  await applyMigrations(db, { after: 23 });
  let heldResponse;
  let holdNext = true;
  const stub = await stubProvider(t, (body, response) => {
    if (holdNext) {
      holdNext = false;
      heldResponse = response;
      return;
    }
    const content = body.messages[0].content === "strict" ? '{"extra":true}' : "replacement";
    response.writeHead(200, { "Content-Type": "application/json" })
      .end(JSON.stringify({ choices: [{ message: { content }, finish_reason: "stop" }] }));
  });
  process.env.DATABASE_URL = url;
  process.env.PROVIDER_CREDENTIALS_KEY = randomBytes(32).toString("hex");
  process.env.INFERENCE_QUEUE_ENABLED = "1";
  const { pool } = await import("../../lib/db.js");
  closeWithDatabase(pool);
  const { claimInferenceJob, completeInferenceJob } = await import("../../lib/inference-jobs.js");
  const { createKey } = await import("../../lib/api-keys.js");
  const { saveProviderCredential } = await import("../../lib/provider-credentials.js");
  const { defaultWorkspaceId } = await import("../../lib/workspaces.js");
  const { POST } = await importRoute("v1/chat/completions/route.js");
  await saveProviderCredential(db, defaultWorkspaceId, "groq", { key: "fixture-provider-secret" });
  const { rows: [project, other] } = await db.query(
    `INSERT INTO projects(name,routing_models,requests_per_minute)
     VALUES('worker',$1,30),('other',$1,30) RETURNING id`,
    [JSON.stringify([{ provider: "groq", model }])],
  );
  const key = await createKey(db, project.id, 1);
  const send = ({ signal, body, queued = true, headers } = {}) => POST(new Request("http://localhost/v1/chat/completions", {
    method: "POST", signal, headers: { Authorization: "Bearer " + key, "Content-Type": "application/json",
      ...(queued && { "X-Multi-LLM-Queue": "1" }), ...headers },
    body: JSON.stringify({ model, messages: [{ role: "user", content: "hello" }], ...body }),
  }));

  const config = new URL("../../lib/provider-config.js", import.meta.url).href;
  const preload = "data:text/javascript," + encodeURIComponent(
    `import { providers } from ${JSON.stringify(config)}; providers.groq.url = ${JSON.stringify(stub.url)};`,
  );
  function worker(watch = false) {
    const child = spawn(process.execPath, ["--import", preload, "scripts/inference-worker.mjs", ...(watch ? ["--watch"] : [])],
      { cwd: new URL("../..", import.meta.url), stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (part) => { stderr += part; });
    const exit = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
    t.after(async () => {
      child.kill("SIGKILL");
      await exit;
    });
    return { child, exit, stderr: () => stderr };
  }
  const latest = async () => (await db.query("SELECT * FROM inference_jobs ORDER BY created_at DESC LIMIT 1")).rows[0];

  await t.test("replaces a killed worker, fences stale claims, and records separate timings", async () => {
    const response = send();
    const queued = await until(async () => (await latest())?.state === "queued" && latest());
    assert.doesNotMatch(JSON.stringify(queued.payload), /fixture-provider-secret|Bearer/);
    await assert.rejects(db.query("UPDATE inference_jobs SET project_id=$2 WHERE id=$1",
      [queued.id, other.id]), { code: "23503" });
    assert.equal((await db.query("SELECT queue_depth FROM inference_queue_metrics")).rows[0].queue_depth, "1");

    const initial = worker();
    await until(() => heldResponse);
    const stale = await latest();
    assert.equal(stale.state, "running");
    assert.equal(await claimInferenceJob(db), undefined);
    await until(async () => (await latest()).lease_expires_at > stale.lease_expires_at);
    initial.child.kill("SIGKILL");
    assert.equal((await initial.exit).signal, "SIGKILL");

    heldResponse = undefined;
    holdNext = true;
    const replacement = worker(true);
    await until(() => heldResponse);
    assert.equal((await latest()).state, "running");
    assert.equal(await completeInferenceJob(db, stale, { result: { provider: "stale", model: "stale" } }), false);
    heldResponse.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      choices: [{ message: { content: "replacement" }, finish_reason: "stop" }],
    }));
    const result = await response;
    assert.equal(result.status, 200, replacement.stderr());
    assert.equal((await result.json()).choices[0].message.content, "replacement");
    const completed = await latest();
    assert.equal(completed.state, "succeeded");
    assert.equal(completed.attempts, 2);
    assert.equal(completed.payload, null);
    assert.equal(completed.result, null);
    assert.equal(completed.deployment, "groq:" + model);
    const { rows: [audit] } = await db.query(
      "SELECT duration_ms,queue_delay_ms,worker_inference_ms FROM calls WHERE id=$1", [completed.call_id],
    );
    assert.equal(audit.queue_delay_ms, completed.queue_delay_ms);
    assert.equal(audit.worker_inference_ms, completed.inference_ms);
    assert.ok(audit.duration_ms > audit.queue_delay_ms + audit.worker_inference_ms);
    const { rows: attempts } = await db.query("SELECT outcome FROM call_attempts WHERE call_id=$1 ORDER BY attempt_no", [completed.call_id]);
    assert.deepEqual(attempts.map(({ outcome }) => outcome), ["pending", "succeeded"]);
    replacement.child.kill("SIGTERM");
    assert.equal((await replacement.exit).code, 0, replacement.stderr());
  });

  await t.test("cancels queued work and expires overdue requests without dispatch", async () => {
    const controller = new AbortController();
    const canceled = send({ signal: controller.signal });
    const queued = await until(async () => (await latest())?.state === "queued" && latest());
    controller.abort();
    assert.equal((await canceled).status, 499);
    assert.equal((await latest()).state, "canceled");
    assert.equal((await latest()).payload, null);

    const expired = send();
    const next = await until(async () => (await latest()).id !== queued.id && latest());
    await db.query("UPDATE inference_jobs SET deadline_at=clock_timestamp() WHERE id=$1", [next.id]);
    assert.equal((await expired).status, 504);
    assert.equal((await latest()).state, "expired");
    assert.equal(await claimInferenceJob(db), undefined);
    assert.equal(stub.requests.length, 2);
  });

  await t.test("exhausted leases terminate before the request deadline", async () => {
    const response = send();
    await until(async () => (await latest()).state === "queued");
    for (const attempt of [1, 2, 3]) {
      const job = await claimInferenceJob(db);
      assert.equal(job.attempts, attempt);
      await db.query("UPDATE inference_jobs SET lease_expires_at=clock_timestamp() WHERE id=$1", [job.id]);
      assert.equal(await completeInferenceJob(db, job, { result: { provider: "stale", model: "stale" } }), false);
    }
    const failed = await response;
    assert.equal(failed.status, 503);
    assert.match((await failed.json()).error.message, /retries exhausted/);
    assert.equal((await latest()).payload, null);
    assert.equal(await claimInferenceJob(db), undefined);
  });

  await t.test("restores strict validation and refuses ineligible opt-ins", async () => {
    const response = send({ body: { messages: [{ role: "user", content: "strict" }], response_format: {
      type: "json_schema", json_schema: { name: "output", strict: true,
        schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false } },
    } } });
    await until(async () => (await latest()).state === "queued");
    const once = worker();
    assert.equal((await once.exit).code, 0, once.stderr());
    const invalid = await response;
    assert.equal(invalid.status, 502);
    assert.equal((await invalid.json()).error.code, "invalid_structured_output");
    const last = (await latest()).id;
    assert.equal((await send({ body: { stream: true } })).status, 400);
    assert.equal((await send({ headers: { "Cache-Control": "no-store" } })).status, 400);
    assert.equal((await latest()).id, last);
  });

  await t.test("requires both gateway enablement and request opt-in", async () => {
    const { providers } = await import("../../lib/provider-config.js");
    providers.groq.url = stub.url;
    assert.equal((await send({ queued: false })).status, 200);
    const last = (await latest()).id;
    process.env.INFERENCE_QUEUE_ENABLED = "0";
    assert.equal((await send()).status, 200);
    assert.equal((await latest()).id, last);
  });
});
