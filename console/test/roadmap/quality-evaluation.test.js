import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { evaluateQuality } from "../../lib/quality-evaluation.js";
import { disposableDatabase } from "./fixtures.js";
import fixture from "./fixtures/quality.json" with { type: "json" };

const script = fileURLToPath(new URL("../../scripts/evaluate-models.mjs", import.meta.url));
const fixtureFile = fileURLToPath(new URL("./fixtures/quality.json", import.meta.url));
const small = "openai/gpt-oss-20b";
const large = "openai/gpt-oss-120b";

function cli(file, options = {}) {
  const env = options.url ? { ...process.env, DATABASE_URL: options.url } : { ...process.env, DATABASE_URL: "" };
  return execFileSync(process.execPath, [script, file, ...(options.url ? ["--persist"] : [])], {
    encoding: "utf8", timeout: 10_000, env, stdio: ["ignore", "pipe", "pipe"],
  });
}

test("scores pinned observations deterministically by task class and split", () => {
  const report = JSON.parse(cli(fixtureFile));
  assert.deepEqual(JSON.parse(cli(fixtureFile)), report);
  const reordered = structuredClone(fixture);
  reordered.suite.cases.reverse();
  reordered.evaluation.deployments.reverse();
  for (const deployment of reordered.evaluation.deployments) deployment.observations.reverse();
  assert.deepEqual(evaluateQuality(reordered).report, report);

  const score = (model, split, taskClass) => report.scores.find((row) =>
    row.model === model && row.split === split && row.task_class === taskClass);
  assert.equal(score(small, "train", "structured_correctness").score, 1);
  assert.equal(score(small, "holdout", "structured_correctness").score, 0);
  assert.equal(score(large, "holdout", "structured_correctness").score, 1);
  assert.equal(score(large, "holdout", "instruction_following").score, 0.5);
  assert.equal(score(large, "holdout", "instruction_following").p90_ms, 63);
  assert.equal(score(small, "holdout", "tool_selection").completion_count, 0);
  assert.equal(score(small, "holdout", "tool_selection").p90_ms, null);
  assert.equal(score(large, "holdout", "tool_selection").score, 1);
});

test("rejects split leakage, reused case IDs and incomplete observations", () => {
  const leaked = structuredClone(fixture);
  leaked.suite.cases[1].request = leaked.suite.cases[0].request;
  assert.throws(() => evaluateQuality(leaked), /appears in train and holdout/);

  const duplicated = structuredClone(fixture);
  duplicated.suite.cases[1].id = duplicated.suite.cases[0].id;
  assert.throws(() => evaluateQuality(duplicated), /Duplicate evaluation case/);

  const missing = structuredClone(fixture);
  missing.evaluation.deployments[0].observations.pop();
  assert.throws(() => evaluateQuality(missing), /observation for every case/);
});

test("stores immutable suites and repeatable score runs on an upgraded database", { timeout: 180_000 }, async (t) => {
  const { db, url } = await disposableDatabase(t, { through: 16 });
  await db.query(await readFile(new URL("../../db/17-quality-evals.sql", import.meta.url), "utf8"));
  const dir = await mkdtemp(join(tmpdir(), "multi-llm-quality-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const expected = JSON.parse(cli(fixtureFile, { url }));
  assert.deepEqual(JSON.parse(cli(fixtureFile, { url })), expected);
  const { rows: stored } = await db.query(
    `SELECT split,task_class,provider,model,sample_count,pass_count,completion_count,score,p90_ms
     FROM quality_eval_scores WHERE run_id=$1 ORDER BY split,task_class,provider,model`, [expected.run_id],
  );
  assert.deepEqual(stored, expected.scores);

  const conflict = structuredClone(fixture);
  conflict.suite.cases[0].expected.json.count = 99;
  const modifiedFile = join(dir, "modified.json");
  await writeFile(modifiedFile, JSON.stringify(conflict));
  assert.throws(() => cli(modifiedFile, { url }), /version already points to different fixtures/);
  const { rows: [single] } = await db.query("SELECT count(*)::integer AS runs FROM quality_eval_runs");
  assert.equal(single.runs, 1);

  const later = structuredClone(fixture);
  later.evaluation.evaluated_at = "2025-01-02T00:00:00Z";
  const laterFile = join(dir, "later.json");
  await writeFile(laterFile, JSON.stringify(later));
  const next = JSON.parse(cli(laterFile, { url }));
  assert.notEqual(next.run_id, expected.run_id);
  assert.equal(next.suite_fingerprint, expected.suite_fingerprint);
  const { rows: [counts] } = await db.query(`
    SELECT (SELECT count(*) FROM quality_eval_suites)::integer AS suites,
           (SELECT count(*) FROM quality_eval_runs)::integer AS runs,
           (SELECT count(*) FROM quality_eval_cases)::integer AS cases,
           (SELECT count(*) FROM quality_eval_results)::integer AS results`);
  assert.deepEqual(counts, { suites: 1, runs: 2, cases: 7, results: 28 });
});
