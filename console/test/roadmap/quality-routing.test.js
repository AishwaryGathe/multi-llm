import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { quotaScope } from "../../lib/provider-quota.js";
import { evaluateQuality, storeQualityEvaluation } from "../../lib/quality-evaluation.js";
import { evaluateQualityRouting } from "../../lib/quality-routing.js";
import { applyMigrations, disposableDatabase, importRoute, stubProvider } from "./fixtures.js";

const baseline = { provider: "groq", model: "openai/gpt-oss-20b" };
const candidate = { provider: "groq", model: "openai/gpt-oss-120b" };
const id = ({ provider, model }) => provider + ":" + model;
const order = [baseline, candidate];
const taskClass = "instruction_following";

function scoreRows(overrides = {}) {
  return ["train", "holdout"].flatMap((split) => order.map((model, index) => ({
    ...model, split, sample_count: 30, completion_count: 30,
    score: index ? 0.8 : 0.5, p90_ms: index ? 40 : 50,
    ...(index && split === "holdout" ? overrides : {}),
  })));
}

test("quality gate requires adequate holdout evidence and protects latency and completion", () => {
  const ids = order.map(id);
  const report = evaluateQualityRouting(ids, scoreRows());
  assert.equal(report.promote, true);
  assert.ok(report.holdout.quality_delta > 0);
  assert.equal(report.holdout.p90_delta_ms, -10);
  for (const [overrides, reason] of [
    [{ sample_count: 29 }, "insufficient_holdout"],
    [{ score: 0.5 }, "no_holdout_gain"],
    [{ p90_ms: 51 }, "latency_regression"],
    [{ completion_count: 29 }, "completion_regression"],
  ]) {
    const rejected = evaluateQualityRouting(ids, scoreRows(overrides));
    assert.equal(rejected.promote, false);
    assert.equal(rejected.reason, reason);
  }
  assert.equal(evaluateQualityRouting(ids, []).reason, "insufficient_training");
  const equalTraining = scoreRows().map((row) => row.split === "train" ? { ...row, score: 0.5 } : row);
  assert.equal(evaluateQualityRouting(ids, equalTraining).reason, "no_training_gain");
});

function evidence(evaluatedAt) {
  const cases = ["train", "holdout"].flatMap((split) => Array.from({ length: 30 }, (_, index) => ({
    id: split + "-" + index, split, task_class: taskClass,
    request: { messages: [{ role: "user", content: "Answer exactly OK for " + split + "-" + index }] },
    expected: { exact: "OK" },
  })));
  return evaluateQuality({
    suite: { version: "quality-routing-v1", cases },
    evaluation: {
      evaluated_at: evaluatedAt,
      deployments: order.map((deployment, index) => ({
        ...deployment,
        observations: cases.map((entry, position) => ({
          case_id: entry.id, completed: true, latency_ms: index ? 40 : 50,
          response: { choices: [{
            message: { role: "assistant", content: position % 30 < (index ? 24 : 15) ? "OK" : "Other" },
            finish_reason: "stop",
          }] },
        })),
      })),
    },
  });
}

test("an opted-in project promotes only eligible buffered deployments with fresh evidence", {
  timeout: 180_000,
}, async (t) => {
  const { db, url, closeWithDatabase } = await disposableDatabase(t, { through: 17 });
  await db.query(await readFile(new URL("../../db/18-project-quality.sql", import.meta.url), "utf8"));
  await applyMigrations(db, { after: 18 });
  const stub = await stubProvider(t, (_body, response) => {
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      choices: [{ message: { content: "OK" }, finish_reason: "stop" }],
    }));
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
  const { POST } = await importRoute("v1/chat/completions/route.js");
  const envelope = encryptProviderKey("groq", "fixture");
  await db.query("INSERT INTO provider_credentials(provider,encrypted_key) VALUES ('groq',$1)", [envelope]);
  const { rows: [project] } = await db.query(
    "INSERT INTO projects(name,routing_models,requests_per_minute) VALUES ('quality',$1,30) RETURNING id",
    [JSON.stringify(order)],
  );
  const key = await createKey(db, project.id, 1);
  const fresh = evidence(new Date(Date.now() - 60_000).toISOString());
  const stale = evidence(new Date(Date.now() - 31 * 86400_000).toISOString());
  await storeQualityEvaluation(pool, fresh);
  await storeQualityEvaluation(pool, stale);
  const path = fileURLToPath(new URL("../../scripts/quality-routing-report.mjs", import.meta.url));
  const report = JSON.parse(execFileSync(process.execPath,
    [path, fresh.report.run_id, taskClass, ...order.map(id)], {
      env: { ...process.env, DATABASE_URL: url }, encoding: "utf8", timeout: 5000,
    }));
  assert.equal(report.promote, true);
  assert.equal(report.candidate, id(candidate));
  assert.equal(report.holdout.p90_delta_ms, -10);
  assert.equal(report.holdout.completion_rate_delta, 0);

  function optIn(runId, models = order, selectedClass = taskClass) {
    return db.query(
      "UPDATE projects SET quality_eval_run_id=$2,quality_task_class=$3,routing_models=$4 WHERE id=$1",
      [project.id, runId, runId ? selectedClass : null, JSON.stringify(models)],
    );
  }

  async function expectModel(expected, fields = {}) {
    const response = await POST(new Request("http://localhost/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "Say OK" }], ...fields }),
    }));
    assert.equal(response.status, 200);
    if (fields.stream) await response.text();
    else assert.equal((await response.json()).model, expected.model);
    assert.equal(stub.requests.at(-1).body.model, expected.model);
  }

  await expectModel(baseline);
  await optIn(fresh.report.run_id);
  await expectModel(candidate);
  await expectModel(baseline, { model: id(baseline) });
  await expectModel(baseline, { stream: true });

  await db.query(
    `INSERT INTO provider_quota_snapshots(provider,credential_id,model,dimension,remaining,observed_at,reset_at)
     VALUES ($1,$2,$3,'requests',0,now(),now()+interval '30 seconds')`,
    quotaScope("groq", envelope, candidate.model),
  );
  await expectModel(baseline);
  await db.query("DELETE FROM provider_quota_snapshots");

  await optIn(fresh.report.run_id, [baseline]);
  await expectModel(baseline);
  await optIn(stale.report.run_id);
  await expectModel(baseline);
  await optIn(fresh.report.run_id, order, "tool_selection");
  await expectModel(baseline);
});
