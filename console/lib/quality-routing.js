import { minimumCompletionRate } from "./model-performance.js";
import { routingModelId } from "./routing-models.js";

export const qualityTaskClasses = ["instruction_following", "tool_selection"];
export const qualityMinimumSamples = 30;

export function qualityTaskForRequest(request) {
  if (!request || request.structured || request.imageCount) return null;
  const config = request.toolConfig;
  if (!config) return "instruction_following";
  return config.tools && config.choice !== "none" ? "tool_selection" : null;
}

export async function qualityScoreRows(db, runId, taskClass) {
  const { rows } = await db.query(
    `SELECT split,provider,model,sample_count,score,completion_count,p90_ms
     FROM quality_eval_scores
     WHERE run_id=$1 AND task_class=$2
       AND evaluated_at BETWEEN now()-interval '30 days' AND now()`,
    [runId, taskClass],
  );
  return rows;
}

// Pick on training scores, then test that single choice on held-out evidence.
export function evaluateQualityRouting(candidates, rows) {
  const baseline = candidates[0] ?? null;
  const train = new Map();
  const holdout = new Map();
  for (const row of rows) {
    if (row.sample_count < qualityMinimumSamples) continue;
    (row.split === "train" ? train : holdout).set(routingModelId(row), row);
  }
  if (!baseline || !train.has(baseline))
    return { baseline, candidate: null, promote: false, reason: "insufficient_training", holdout: null };
  let candidate = baseline;
  for (const id of candidates.slice(1)) {
    const score = train.get(id)?.score;
    if (score !== undefined && score > train.get(candidate).score) candidate = id;
  }
  if (candidate === baseline)
    return { baseline, candidate: null, promote: false, reason: "no_training_gain", holdout: null };

  const before = holdout.get(baseline);
  const after = holdout.get(candidate);
  if (!before || !after || before.sample_count !== after.sample_count ||
      before.p90_ms === null || after.p90_ms === null)
    return { baseline, candidate, promote: false, reason: "insufficient_holdout", holdout: null };

  const completionBefore = before.completion_count / before.sample_count;
  const completionAfter = after.completion_count / after.sample_count;
  const holdoutReport = {
    sample_count: before.sample_count,
    baseline_score: before.score,
    candidate_score: after.score,
    quality_delta: after.score - before.score,
    baseline_p90_ms: before.p90_ms,
    candidate_p90_ms: after.p90_ms,
    p90_delta_ms: after.p90_ms - before.p90_ms,
    baseline_completion_rate: completionBefore,
    candidate_completion_rate: completionAfter,
    completion_rate_delta: completionAfter - completionBefore,
  };
  const reason = holdoutReport.quality_delta <= 0 ? "no_holdout_gain"
    : holdoutReport.p90_delta_ms > 0 ? "latency_regression"
      : completionAfter < minimumCompletionRate || completionAfter < completionBefore ? "completion_regression"
        : "holdout_passed";
  return { baseline, candidate, promote: reason === "holdout_passed", reason, holdout: holdoutReport };
}

export async function prioritizeQuality(db, candidates, policy) {
  const rows = await qualityScoreRows(db, policy.runId, policy.taskClass);
  const report = evaluateQualityRouting(candidates.map(routingModelId), rows);
  return report.promote ? candidates.find((candidate) => routingModelId(candidate) === report.candidate) : undefined;
}
