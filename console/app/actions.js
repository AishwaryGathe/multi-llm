"use server";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { isAdmin, sessionCookie } from "../lib/admin";
import { redirect } from "next/navigation";
import { routingModelId, routingModels } from "../lib/routing-models";
import { qualityTaskClasses } from "../lib/quality-routing";
import { defaultWorkspaceId } from "../lib/workspaces";
import { pool } from "../lib/db";
import { clearProjectCache } from "../lib/semantic-cache";
import { createKey, replaceKey } from "../lib/api-keys";

export async function createProject(form) {
  if (!await isAdmin((await cookies()).get(sessionCookie)?.value))
    throw new Error("Sign in required");
  const name = String(form.get("name") || "").trim();
  if (!name || name.length > 80)
    throw new Error("Enter a name between 1 and 80 characters");
  const {
    rows: [project],
  } = await pool.query("INSERT INTO projects(name) VALUES($1) RETURNING id", [
    name,
  ]);
  revalidatePath("/products");
  revalidatePath("/");
  redirect("/products/" + project.id);
}

export async function issueKey(projectId, expiry) {
  if (!await isAdmin((await cookies()).get(sessionCookie)?.value))
    throw new Error("Sign in required");
  if (typeof expiry !== "string" ||
      (expiry !== "" && (!/^\d{1,4}$/.test(expiry) || +expiry < 1 || +expiry > 3650)))
    throw new Error("Enter an expiry between 1 and 3650 days.");
  const key = await createKey(pool, projectId, expiry === "" ? null : Number(expiry));
  revalidatePath("/products/" + projectId);
  return key;
}

export async function rotateKey(projectId, keyId, overlapHours) {
  if (!await isAdmin((await cookies()).get(sessionCookie)?.value))
    throw new Error("Sign in required");
  if (![1, 24, 168].includes(overlapHours))
    throw new Error("Choose a valid overlap.");
  const key = await replaceKey(pool, projectId, keyId, overlapHours);
  revalidatePath("/products/" + projectId);
  return key;
}

export async function revokeKey(form) {
  if (!await isAdmin((await cookies()).get(sessionCookie)?.value))
    throw new Error("Sign in required");
  const { rows } = await pool.query(
    `UPDATE api_keys k SET revoked_at=now() FROM projects p
     WHERE k.id=$1 AND k.revoked_at IS NULL AND p.id=k.project_id AND p.workspace_id=$2
     RETURNING k.project_id`,
    [form.get("id"), defaultWorkspaceId],
  );
  if (rows.length) revalidatePath("/products/" + rows[0].project_id);
}

export async function saveProjectLimits(projectId, form) {
  if (!await isAdmin((await cookies()).get(sessionCookie)?.value))
    throw new Error("Sign in required");
  const path = "/products/" + projectId;
  const requests = String(form.get("requests_per_minute") ?? "").trim();
  const concurrent = String(form.get("concurrent_requests") ?? "").trim();
  const budget = String(form.get("monthly_token_budget") ?? "").trim();
  const valid = (value, max) =>
    /^[0-9]{1,16}$/.test(value) &&
    Number(value) >= 1 &&
    Number(value) <= max;
  if (
    !valid(requests, 2147483647) ||
    !valid(concurrent, 2147483647) ||
    (budget !== "" && !valid(budget, Number.MAX_SAFE_INTEGER))
  )
    redirect(path + "?limits=invalid");
  await pool.query(
    `UPDATE projects SET requests_per_minute=$2, concurrent_requests=$3,
      monthly_token_budget=$4 WHERE id=$1 AND workspace_id=$5`,
    [projectId, requests, concurrent, budget || null, defaultWorkspaceId],
  );
  redirect(path + "?limits=saved");
}

export async function saveProjectRouting(projectId, form) {
  if (!await isAdmin((await cookies()).get(sessionCookie)?.value))
    throw new Error("Sign in required");
  const path = "/products/" + projectId;
  const mode = form.get("routing_mode");
  const selected = form.getAll("routing_model");
  const catalog = new Map(routingModels.map((model) => [routingModelId(model), model]));
  if (
    !["workspace", "custom"].includes(mode) ||
    (mode === "custom" && (
      selected.length === 0 ||
      new Set(selected).size !== selected.length ||
      selected.some((id) => !catalog.has(id))
    ))
  )
    redirect(path + "?routing=invalid");

  const policy = mode === "custom"
    ? selected.map((id) => {
        const { provider, model } = catalog.get(id);
        return { provider, model };
      })
    : null;
  const prioritizeFast = form.has("prioritize_fast_models");
  const runId = String(form.get("quality_eval_run_id") ?? "").trim();
  const taskClass = form.get("quality_task_class");
  if (runId && (mode !== "custom" || prioritizeFast || !/^[a-f0-9]{64}$/.test(runId) ||
      !qualityTaskClasses.includes(taskClass)))
    redirect(path + "?routing=quality-invalid");

  const { rowCount } = await pool.query(
    `UPDATE projects SET routing_models=$2, prioritize_fast_models=$3,
       quality_eval_run_id=$4, quality_task_class=$5, semantic_cache_epoch=semantic_cache_epoch+1
     WHERE id=$1 AND workspace_id=$6 AND ($4::text IS NULL OR EXISTS (SELECT 1 FROM quality_eval_runs WHERE id=$4))`,
    [projectId, policy ? JSON.stringify(policy) : null, prioritizeFast, runId || null, runId ? taskClass : null, defaultWorkspaceId],
  );
  if (!rowCount) redirect(path + "?routing=quality-invalid");
  redirect(path + "?routing=saved");
}

export async function saveProjectCache(projectId, form) {
  if (!await isAdmin((await cookies()).get(sessionCookie)?.value))
    throw new Error("Sign in required");
  const action = form.get("action");
  if (!["save", "clear"].includes(action)) throw new Error("Invalid cache action");
  const enabled = action === "save" ? form.has("semantic_cache_enabled") : null;
  if (!await clearProjectCache(pool, defaultWorkspaceId, projectId, enabled))
    redirect("/products");
  redirect("/products/" + projectId + "?cache=saved");
}
