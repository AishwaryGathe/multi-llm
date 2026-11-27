import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

const scoringVersion = 1;
const splits = new Set(["train", "holdout"]);
const taskClasses = new Set(["structured_correctness", "instruction_following", "tool_selection"]);
const identifier = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const functionName = /^[A-Za-z0-9_-]{1,64}$/;

function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function canonical(value) {
  return JSON.stringify(value, (_key, entry) => object(entry)
    ? Object.fromEntries(Object.keys(entry).sort().map((key) => [key, entry[key]]))
    : entry);
}

function digest(value) {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

function stringList(value) {
  return Array.isArray(value) && value.every((item) => typeof item === "string" && item.length > 0);
}

function validateCase(entry) {
  requireValue(identifier.test(entry?.id ?? "") && typeof entry.id === "string" &&
    splits.has(entry.split) && taskClasses.has(entry.task_class) &&
    object(entry.request) && object(entry.expected), "Invalid evaluation case");
  const expected = entry.expected;
  switch (entry.task_class) {
    case "structured_correctness":
      requireValue(Object.hasOwn(expected, "json"), "Structured case requires expected.json");
      break;
    case "instruction_following":
      requireValue((expected.includes === undefined || stringList(expected.includes)) &&
        (expected.excludes === undefined || stringList(expected.excludes)) &&
        (expected.exact === undefined || typeof expected.exact === "string") &&
        (expected.exact !== undefined || expected.includes?.length || expected.excludes?.length),
      "Instruction case requires exact text, required phrases, or forbidden phrases");
      break;
    case "tool_selection":
      requireValue(typeof expected.name === "string" && functionName.test(expected.name) &&
        object(expected.arguments), "Tool case requires a function name and expected arguments");
      break;
  }
}

function parsed(text) {
  if (typeof text !== "string") return undefined;
  try { return JSON.parse(text); }
  catch { return undefined; }
}

function passes(entry, response) {
  const choice = response?.choices?.[0];
  const message = choice?.message;
  if (message?.role !== "assistant") return false;
  const expected = entry.expected;
  if (entry.task_class === "tool_selection") {
    const calls = message.tool_calls;
    return choice.finish_reason === "tool_calls" && Array.isArray(calls) && calls.length === 1 &&
      calls[0]?.type === "function" && calls[0].function?.name === expected.name &&
      isDeepStrictEqual(parsed(calls[0].function.arguments), expected.arguments);
  }
  if (choice.finish_reason !== "stop" || typeof message.content !== "string") return false;
  if (entry.task_class === "structured_correctness")
    return isDeepStrictEqual(parsed(message.content), expected.json);
  return (expected.exact === undefined || message.content === expected.exact) &&
    (expected.includes ?? []).every((text) => message.content.includes(text)) &&
    (expected.excludes ?? []).every((text) => !message.content.includes(text));
}

export function evaluateQuality({ suite, evaluation }) {
  requireValue(typeof suite?.version === "string" && identifier.test(suite.version) &&
    Array.isArray(suite.cases) && suite.cases.length > 0, "Invalid evaluation suite");
  const caseMap = new Map();
  const requestSplits = new Map();
  for (const entry of suite.cases) {
    validateCase(entry);
    requireValue(!caseMap.has(entry.id), "Duplicate evaluation case " + entry.id);
    const requestId = digest(entry.request);
    const priorSplit = requestSplits.get(requestId);
    if (priorSplit) throw new Error(priorSplit === entry.split
      ? "Duplicate request in evaluation split" : "An evaluation request appears in train and holdout");
    requestSplits.set(requestId, entry.split);
    caseMap.set(entry.id, entry);
  }
  requireValue(new Set(suite.cases.map(({ split }) => split)).size === splits.size,
    "Evaluation suite must contain train and holdout cases");

  const time = evaluation?.evaluated_at;
  requireValue(typeof time === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(time) &&
    Number.isFinite(Date.parse(time)) && Date.parse(time) <= Date.now() &&
    Array.isArray(evaluation.deployments) && evaluation.deployments.length > 0, "Invalid evaluation run");
  const evaluatedAt = new Date(time).toISOString();
  requireValue(evaluatedAt === (time.includes(".") ? time : time.replace("Z", ".000Z")),
    "Invalid evaluation timestamp");
  const sortedCases = [...caseMap.keys()].sort().map((id) => caseMap.get(id));
  const fingerprint = digest({ version: suite.version, scoringVersion, cases: sortedCases });
  const deployments = new Map();
  for (const entry of evaluation.deployments) {
    const { provider, model, observations } = entry;
    requireValue(typeof provider === "string" && identifier.test(provider) && typeof model === "string" &&
      model.length > 0 && model.length <= 200 && Array.isArray(observations), "Invalid evaluation deployment");
    const id = canonical([provider, model]);
    requireValue(!deployments.has(id), "Duplicate evaluation deployment " + provider + ":" + model);
    const byCase = new Map();
    for (const item of observations) {
      const { case_id: caseId, completed, latency_ms: latency, response } = item;
      requireValue(caseMap.has(caseId) && !byCase.has(caseId) && typeof completed === "boolean" &&
        (completed ? object(response) : response == null) &&
        (latency === null ? !completed : Number.isInteger(latency) && latency >= 0 && latency <= 2147483647),
      "Invalid or duplicate observation for " + caseId);
      byCase.set(caseId, item);
    }
    requireValue(byCase.size === sortedCases.length, "Every deployment needs an observation for every case");
    deployments.set(id, {
      provider, model, observations: sortedCases.map(({ id }) => byCase.get(id)),
    });
  }
  const ordered = [...deployments.keys()].sort().map((id) => deployments.get(id));
  const runId = digest({ fingerprint, evaluatedAt, deployments: ordered });
  const rows = [];
  const grouped = new Map();
  for (const { provider, model, observations } of ordered) {
    for (const item of observations) {
      const entry = caseMap.get(item.case_id);
      const passed = item.completed && passes(entry, item.response);
      rows.push({ provider, model, case_id: entry.id, completed: item.completed, passed, latency_ms: item.latency_ms });
      const key = canonical([entry.split, entry.task_class, provider, model]);
      if (!grouped.has(key)) grouped.set(key, {
        split: entry.split, task_class: entry.task_class, provider, model, sample_count: 0,
        pass_count: 0, completion_count: 0, latencies: [],
      });
      const group = grouped.get(key);
      group.sample_count++;
      group.pass_count += Number(passed);
      group.completion_count += Number(item.completed);
      if (item.completed) group.latencies.push(item.latency_ms);
    }
  }
  const scores = [...grouped.keys()].sort().map((key) => {
    const { latencies, ...group } = grouped.get(key);
    latencies.sort((a, b) => a - b);
    const index = (latencies.length - 1) * 0.9;
    const low = Math.floor(index);
    const p90 = latencies.length ? latencies[low] + (index - low) * (latencies[Math.ceil(index)] - latencies[low]) : null;
    return { ...group, score: group.pass_count / group.sample_count, p90_ms: p90 };
  });
  return {
    report: { run_id: runId, suite_version: suite.version, suite_fingerprint: fingerprint, evaluated_at: evaluatedAt, scores },
    cases: sortedCases.map(({ id, split, task_class }) => ({ case_id: id, split, task_class })),
    rows,
  };
}

export async function storeQualityEvaluation(pool, { report, cases, rows }) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query("INSERT INTO quality_eval_suites(version,fingerprint) VALUES ($1,$2) ON CONFLICT DO NOTHING",
      [report.suite_version, report.suite_fingerprint]);
    const { rows: [suite] } = await db.query("SELECT fingerprint FROM quality_eval_suites WHERE version=$1",
      [report.suite_version]);
    if (suite.fingerprint !== report.suite_fingerprint)
      throw new Error("Evaluation suite version already points to different fixtures");

    const { rowCount } = await db.query(
      `INSERT INTO quality_eval_runs(id,suite_version,evaluated_at) VALUES ($1,$2,$3)
       ON CONFLICT DO NOTHING`, [report.run_id, report.suite_version, report.evaluated_at],
    );
    if (rowCount) {
      await db.query(`
        INSERT INTO quality_eval_cases(suite_version,case_id,split,task_class)
        SELECT $1,case_id,split,task_class FROM jsonb_to_recordset($2::jsonb)
          AS c(case_id text,split text,task_class text)
        ON CONFLICT DO NOTHING`, [report.suite_version, JSON.stringify(cases)]);
      await db.query(`
        INSERT INTO quality_eval_results(run_id,suite_version,provider,model,case_id,completed,passed,latency_ms)
        SELECT $1,$2,provider,model,case_id,completed,passed,latency_ms
        FROM jsonb_to_recordset($3::jsonb)
          AS r(provider text,model text,case_id text,completed boolean,passed boolean,latency_ms integer)`,
      [report.run_id, report.suite_version, JSON.stringify(rows)]);
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}
