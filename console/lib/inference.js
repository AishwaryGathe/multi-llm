import { defaultWorkspaceId } from "./workspaces.js";
import { chatFirstTextBudgetMs } from "./chat-timing.js";
import { pool } from "./db.js";
import { routeInference } from "./providers.js";
import { enqueueInference, waitForInferenceJob } from "./inference-jobs.js";
import { admitProjectRequest } from "./project-limits.js";

const requestBudgetMs = 180_000;

export function rejectCall(status, message) {
  throw Object.assign(new Error(message), { status });
}

// Commit the initial row before contacting the Space so interrupted requests
// remain visible. Queued requests return the admission connection before waiting.
export async function runInference(source, prepare, signal, onDelta, onProgress) {
  const started = performance.now();
  const deadline = AbortSignal.timeout(requestBudgetMs);
  let db = await pool.connect();
  const controller = new AbortController();
  const timing = {};
  let id,
    locked = false,
    status = 500,
    message,
    result;
  try {
    const call = await db.query(
      "INSERT INTO calls(source) VALUES ($1) RETURNING id",
      [source],
    );
    id = call.rows[0].id;
    const { data, projectId, workspaceId = defaultWorkspaceId, selection, stream, includeUsage, allowCache, queued } = await prepare(db, id);
    const projectRouting = projectId
      ? await admitProjectRequest(db, id, projectId, data, workspaceId)
      : null;
    const lockGemma = async () => {
      locked = (
        await db.query("SELECT pg_try_advisory_lock(4837102) AS acquired")
      ).rows[0].acquired;
      return locked;
    };
    const unlockGemma = async () => {
      await db.query("SELECT pg_advisory_unlock(4837102)");
      locked = false;
    };
    const signals = [controller.signal, deadline];
    if (signal) signals.push(signal);
    const requestSignal = AbortSignal.any(signals);
    const cache = allowCache && !stream && projectRouting?.cache ? { ...projectRouting.cache, projectId } : null;
    if (queued) {
      requestSignal.throwIfAborted();
      const jobId = await enqueueInference(db, { callId: id, projectId, workspaceId, data,
        routing: projectRouting, cache, remainingMs: Math.max(0, Math.floor(requestBudgetMs - (performance.now() - started))) });
      db.release();
      db = null;
      result = await waitForInferenceJob(pool, jobId, workspaceId, projectId, requestSignal, deadline, timing);
    } else result = await routeInference(
      db,
      id,
      data,
      requestSignal,
      selection,
      { lockGemma, unlockGemma },
      projectRouting?.models,
      stream && onDelta
        ? (metadata, content) => onDelta({ ...metadata, includeUsage }, content)
        : undefined,
      source === "chat" && stream ? {
        firstTextDeadline: started + chatFirstTextBudgetMs,
        onProgress,
      } : undefined,
      projectRouting?.prioritizeFast,
      projectRouting?.quality,
      workspaceId,
      cache,
    );
    if (source === "chat" && !result.content.trim())
      rejectCall(502, "The provider returned an empty response");
    status = 200;
    return { id, status, result, stream, includeUsage };
  } catch (cause) {
    status = deadline.aborted
      ? 504
      : signal?.aborted
        ? 499
        : cause.status || 502;
    message = deadline.aborted
      ? "Inference timed out"
      : signal?.aborted
        ? "Client disconnected"
        : cause.status
          ? cause.message
          : "Service unavailable";
    return {
      id,
      status,
      error: message,
      code: status === 429 && cause.code?.startsWith("project_") ? cause.code :
        status === 502 ? cause.publicCode : undefined,
      retryAfter: cause.retryAfter,
      param: status === 400 ? cause.param : undefined,
    };
  } finally {
    controller.abort();
    try {
      if (id)
        await (db ?? pool).query(
          `UPDATE calls SET status=$2,duration_ms=$3,error_message=$4,
        input_tokens=$5,output_tokens=$6,estimated=$7,cache_hit=$8
        ${db ? "" : ",queue_delay_ms=$9,worker_inference_ms=$10"} WHERE id=$1`,
          [
            id,
            status,
            Math.round(performance.now() - started),
            message,
            result?.input,
            result?.output,
            result?.estimated ?? true,
            result?.cacheHit ?? false,
            ...(db ? [] : [timing.queue, timing.inference]),
          ],
        );
    } finally {
      let discard = false;
      if (locked) {
        try {
          await db.query("SELECT pg_advisory_unlock(4837102)");
        } catch {
          discard = true;
        }
      }
      db?.release(discard);
    }
  }
}
