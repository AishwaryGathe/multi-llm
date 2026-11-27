const monthStart = "date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'";
const tokenCount = "coalesce(input_tokens, 0)::bigint + coalesce(output_tokens, 0)";

export async function monthlyUsage(db, projectId) {
  const { rows: [usage] } = await db.query(
    `SELECT coalesce(sum(${tokenCount}), 0) AS tokens,
      coalesce(bool_or(estimated), false) AS estimated
     FROM calls WHERE project_id=$1 AND status=200
       AND coalesce(admitted_at, started_at) >= (${monthStart})`,
    [projectId],
  );
  return usage;
}

function limitError(code, message, retryAfter, status = 429) {
  return Object.assign(new Error(message), { status, code, retryAfter });
}

// Serialize admission across processes and keys for the same project. Each
// reservation expires after the request deadline, even if the process exits.
export async function admitProjectRequest(db, id, projectId, [prompt, maxTokens, chatRequest], workspaceId) {
  const reservation = (chatRequest?.estimatedInput ?? Math.ceil(Array.from(prompt).length / 4)) + maxTokens;
  await db.query("BEGIN");
  try {
    const { rows: [limits] } = await db.query(
      `SELECT requests_per_minute, concurrent_requests, monthly_token_budget, routing_models, prioritize_fast_models,
              quality_eval_run_id, quality_task_class, semantic_cache_enabled, semantic_cache_epoch
       FROM projects WHERE id=$1 AND workspace_id=$2 FOR UPDATE`,
      [projectId, workspaceId],
    );
    if (!limits) throw limitError("project_not_found", "Project not found", undefined, 404);
    const { rows: [recent] } = await db.query(
      `SELECT count(*) FILTER (WHERE admitted_at > now() - interval '1 minute') AS requests,
        count(*) FILTER (WHERE status IS NULL
          AND admitted_at > now() - interval '4 minutes') AS active,
        coalesce(sum(reserved_tokens) FILTER (WHERE status IS NULL
          AND admitted_at > now() - interval '4 minutes'), 0) AS reserved,
        coalesce(sum(${tokenCount}) FILTER (WHERE status=200
          AND coalesce(admitted_at, started_at) >= (${monthStart})), 0) AS used
       FROM calls WHERE project_id=$1 AND (
         admitted_at > now() - interval '4 minutes'
         OR ($2::boolean AND coalesce(admitted_at, started_at) >= (${monthStart}))
       )`,
      [projectId, limits.monthly_token_budget !== null],
    );
    if (Number(recent.requests) >= limits.requests_per_minute)
      throw limitError("project_rate_limit", "Project request limit per minute reached.", 60);
    if (Number(recent.active) >= limits.concurrent_requests)
      throw limitError("project_concurrency_limit", "Project concurrent request limit reached.", 1);
    if (limits.monthly_token_budget !== null) {
      const budget = BigInt(limits.monthly_token_budget);
      const requested = BigInt(recent.used) + BigInt(reservation);
      if (requested > budget)
        throw limitError("project_token_budget", "Project monthly token budget cannot cover this request.");
      if (requested + BigInt(recent.reserved) > budget)
        throw limitError("project_token_budget", "In-flight requests are reserving the remaining project token budget.", 1);
    }
    await db.query(
      "UPDATE calls SET admitted_at=now(), reserved_tokens=$2 WHERE id=$1",
      [id, reservation],
    );
    await db.query("COMMIT");
    return {
      models: limits.routing_models, prioritizeFast: limits.prioritize_fast_models,
      cache: limits.semantic_cache_enabled ? { epoch: limits.semantic_cache_epoch } : null,
      quality: limits.quality_eval_run_id
        ? { runId: limits.quality_eval_run_id, taskClass: limits.quality_task_class }
        : null,
    };
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}
