import { setTimeout as sleep } from "node:timers/promises";
import { normalizeResponseFormat } from "./structured-output.js";
import { routeInference } from "./providers.js";

const leaseMs = 10_000;
const maxAttempts = 3;
const active = "state IN ('queued','running')";
const exhausted = "state='running' AND attempts >= $1 AND lease_expires_at<=clock_timestamp()";
const liveLease = "state='running' AND lease_expires_at>clock_timestamp() AND deadline_at>clock_timestamp()";
const validLease = `id=$1 AND lease_epoch=$2 AND ${liveLease}`;

export async function enqueueInference(db, { callId, projectId, workspaceId, data, routing, cache, remainingMs }) {
  const { rows: [job] } = await db.query(
    `INSERT INTO inference_jobs(call_id,project_id,workspace_id,deployment,deadline_at,payload)
     VALUES ($1,$2,$3,$4,clock_timestamp()+$5*interval '1 millisecond',$6)
     RETURNING id`,
    [callId, projectId, workspaceId, data[2]?.model ?? null, remainingMs, { data, routing, cache }],
  );
  return job.id;
}

async function settleAbandoned(db, jobId) {
  await db.query(
    `WITH abandoned AS (
       SELECT id FROM inference_jobs
       WHERE ${active} AND (deadline_at<=clock_timestamp() OR (${exhausted}))
         AND ($2::uuid IS NULL OR id=$2)
       ORDER BY created_at LIMIT 100 FOR UPDATE SKIP LOCKED
     )
     UPDATE inference_jobs j SET
       state=CASE WHEN deadline_at<=clock_timestamp() THEN 'expired' ELSE 'failed' END,
       payload=NULL, lease_expires_at=NULL, finished_at=clock_timestamp()
     FROM abandoned WHERE j.id=abandoned.id`, [maxAttempts, jobId ?? null],
  );
}

export async function claimInferenceJob(db) {
  await settleAbandoned(db);
  await db.query(
    `DELETE FROM inference_jobs WHERE id IN (
       SELECT id FROM inference_jobs WHERE finished_at<clock_timestamp()-interval '1 hour'
       ORDER BY finished_at LIMIT 100 FOR UPDATE SKIP LOCKED
     )`,
  );
  const { rows: [job] } = await db.query(
    `WITH next AS (
       SELECT id FROM inference_jobs WHERE deadline_at>clock_timestamp() AND attempts<$2
         AND (state='queued' OR (state='running' AND lease_expires_at<=clock_timestamp()))
       ORDER BY created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
     )
     UPDATE inference_jobs j SET state='running', attempts=attempts+1, lease_epoch=lease_epoch+1,
       lease_expires_at=LEAST(deadline_at,clock_timestamp()+$1*interval '1 millisecond'),
       started_at=clock_timestamp(),
       queue_delay_ms=COALESCE(queue_delay_ms,round(extract(epoch FROM clock_timestamp()-created_at)*1000)::int)
     FROM next WHERE j.id=next.id RETURNING j.*,
       GREATEST(0,floor(extract(epoch FROM deadline_at-clock_timestamp())*1000))::int AS remaining_ms`,
    [leaseMs, maxAttempts],
  );
  return job;
}

export async function completeInferenceJob(db, job, { result, error }) {
  const { rowCount } = await db.query(
    `UPDATE inference_jobs SET state=$3,result=$4,error=$5,payload=NULL,lease_expires_at=NULL,
       finished_at=clock_timestamp(),inference_ms=round(extract(epoch FROM clock_timestamp()-started_at)*1000)::int,
       deployment=COALESCE($6,deployment)
     WHERE ${validLease}`,
    [job.id, job.lease_epoch, result ? "succeeded" : "failed", result, error,
      result ? result.provider + ":" + result.model : null],
  );
  return rowCount === 1;
}

export async function waitForInferenceJob(db, id, workspaceId, projectId, signal, deadline, timing) {
  let finished = false;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { rows: [job] } = await db.query(
        `SELECT state,result,error,queue_delay_ms,inference_ms,
           deadline_at<=clock_timestamp() OR
           (state='running' AND attempts >= $4 AND lease_expires_at<=clock_timestamp()) AS abandoned
         FROM inference_jobs WHERE id=$1 AND workspace_id=$2 AND project_id=$3`,
        [id, workspaceId, projectId, maxAttempts],
      );
      if (!job) throw Object.assign(new Error("Inference job unavailable"), { status: 503 });
      timing.queue = job.queue_delay_ms;
      timing.inference = job.inference_ms;
      if (job.state === "queued" || job.state === "running") {
        if (job.abandoned) await settleAbandoned(db, id);
        await sleep(150, undefined, { signal });
        continue;
      }
      finished = true;
      if (job.state === "succeeded") {
        await db.query("UPDATE inference_jobs SET result=NULL WHERE id=$1 AND workspace_id=$2 AND project_id=$3",
          [id, workspaceId, projectId]);
        return job.result;
      }
      if (job.state === "expired") throw Object.assign(new Error("Inference timed out"), { status: 504 });
      if (job.state === "canceled") throw Object.assign(new Error("Client disconnected"), { status: 499 });
      throw Object.assign(new Error(job.error?.message ?? "Inference worker retries exhausted"), job.error ?? { status: 503 });
    }
  } finally {
    if (!finished) {
      await db.query(
        `UPDATE inference_jobs SET state=CASE WHEN $4 OR deadline_at<=clock_timestamp() THEN 'expired' ELSE 'canceled' END,
           payload=NULL, lease_expires_at=NULL, finished_at=clock_timestamp()
         WHERE id=$1 AND workspace_id=$2 AND project_id=$3 AND ${active}`, [id, workspaceId, projectId, deadline.aborted],
      );
    }
  }
}

function publicError(error) {
  return {
    status: error.status || 502,
    message: error.status ? error.message : "Service unavailable",
    param: error.param,
    publicCode: error.publicCode,
    retryAfter: error.retryAfter,
  };
}

export async function workInferenceJob(pool) {
  const db = await pool.connect();
  let locked = false;
  try {
    const job = await claimInferenceJob(db);
    if (!job) return false;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(job.remaining_ms)]);
    // Use a separate connection so renewal never queues behind the inference session.
    let renewal;
    const heartbeat = setInterval(() => {
      if (renewal) return;
      renewal = pool.query(
        `UPDATE inference_jobs SET lease_expires_at=LEAST(deadline_at,clock_timestamp()+$3*interval '1 millisecond')
         WHERE ${validLease}`, [job.id, job.lease_epoch, leaseMs],
      ).then(({ rowCount }) => { if (!rowCount) controller.abort(); }, () => controller.abort())
        .finally(() => { renewal = undefined; });
    }, leaseMs / 4);
    const lockGemma = async () => {
      locked = (await db.query("SELECT pg_try_advisory_lock(4837102) AS acquired")).rows[0].acquired;
      return locked;
    };
    const unlockGemma = async () => {
      await db.query("SELECT pg_advisory_unlock(4837102)");
      locked = false;
    };
    const { data, routing, cache } = job.payload;
    const audit = {
      // Each lease has its own attempt numbers, including when an earlier worker is still unwinding.
      attemptOffset: (job.attempts - 1) * 100000,
      async updateCall(sql, params) {
        const { rowCount } = await db.query(
          `WITH lease AS (
             SELECT 1 FROM inference_jobs WHERE call_id=$1 AND lease_epoch=$${params.length + 1}
               AND ${liveLease} FOR UPDATE
           )
           ${sql} AND EXISTS (SELECT 1 FROM lease)`,
          [...params, job.lease_epoch],
        );
        if (!rowCount) {
          controller.abort();
          signal.throwIfAborted();
        }
      },
    };
    try {
      let outcome;
      try {
        if (data[2]?.structured) data[2].structured = normalizeResponseFormat(data[2].structured.format);
        const result = await routeInference(db, job.call_id, data, signal, undefined,
          { lockGemma, unlockGemma }, routing.models, undefined, undefined, routing.prioritizeFast,
          routing.quality, job.workspace_id, cache, audit);
        outcome = { result };
      } catch (error) {
        outcome = { error: publicError(error) };
      }
      if (!signal.aborted) await completeInferenceJob(db, job, outcome);
    } finally {
      clearInterval(heartbeat);
      await renewal;
    }
    return true;
  } finally {
    db.release(locked);
  }
}
