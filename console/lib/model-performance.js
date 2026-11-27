import { defaultWorkspaceId } from "./workspaces.js";

export const performanceKinds = {
  console_chat: { label: "Console chat", latency: "First text" },
  product_completion: { label: "Product API · complete", latency: "Full response" },
  product_stream: { label: "Product API · streaming", latency: "First text" },
};

export const minimumSamples = 10;
export const minimumCompletionRate = 0.9;
const explorationRate = 0.1;
const modelKey = ({ provider, model }) => provider + ":" + model;

export async function modelPerformance(db, kind, workspaceId = defaultWorkspaceId) {
  const { rows } = await db.query(
    `WITH recent AS (
       SELECT provider,model,outcome,started_at,
         CASE WHEN $1='product_completion' THEN duration_ms ELSE first_text_ms END AS latency
       FROM call_attempts
       WHERE traffic_kind=$1 AND EXISTS (SELECT 1 FROM calls WHERE id=call_id AND workspace_id=$2)
         AND started_at >= now()-interval '24 hours'
         AND outcome IN ('succeeded','failed') AND NOT client_cancelled
         AND model IS NOT NULL
     )
     SELECT provider,model,count(*)::integer AS attempts,
       (count(*) FILTER (WHERE outcome='succeeded'))::integer AS successes,
       (count(latency) FILTER (WHERE outcome='succeeded'))::integer AS samples,
       round(percentile_cont(0.5) WITHIN GROUP (ORDER BY latency)
         FILTER (WHERE outcome='succeeded')) AS median_ms,
       round(percentile_cont(0.9) WITHIN GROUP (ORDER BY latency)
         FILTER (WHERE outcome='succeeded')) AS p90_ms,
       max(started_at) AS last_seen
     FROM recent GROUP BY provider,model
     ORDER BY p90_ms NULLS LAST, (count(*) FILTER (WHERE outcome='succeeded'))::float/count(*) DESC, model,provider`,
    [kind, workspaceId],
  );
  return rows.map((row) => ({
    ...row,
    status: row.attempts < minimumSamples ? "collecting"
      : row.successes / row.attempts < minimumCompletionRate ? "unreliable"
      : row.samples < Math.ceil(minimumSamples * minimumCompletionRate) ? "collecting"
      : "ranked",
  }));
}

export function prioritizeModels(candidates, stats, random = Math.random) {
  const eligible = new Map(candidates.map((candidate) => [modelKey(candidate), candidate]));
  const ranked = stats
    .filter((row) => row.status === "ranked" && eligible.has(modelKey(row)))
    .map((row) => eligible.get(modelKey(row)));
  if (eligible.size < 2 || random() >= explorationRate) return ranked;

  const seen = new Map(stats.map((row) => [modelKey(row), row]));
  const alternatives = candidates.filter((candidate) =>
    modelKey(candidate) !== (ranked[0] && modelKey(ranked[0])),
  );
  const leastAttempts = Math.min(...alternatives.map((candidate) =>
    seen.get(modelKey(candidate))?.attempts ?? 0,
  ));
  const explorationPool = alternatives.filter((candidate) =>
    (seen.get(modelKey(candidate))?.attempts ?? 0) === leastAttempts,
  );
  const exploration = explorationPool[Math.floor(random() * explorationPool.length)];
  return [exploration, ...ranked.filter((candidate) => candidate !== exploration)];
}
