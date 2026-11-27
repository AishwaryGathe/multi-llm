import { createHash } from "node:crypto";

const embeddingVersion = "text-wrappers-v1";
export const cacheSimilarityThreshold = 0.88;
const sha = (value) => createHash("sha256").update(value).digest("hex");

export function embedCachePrompt(text) {
  // Recognize only boilerplate surrounding a small set of task verbs.
  // Preserve case, punctuation, ordering and every argument in the task body.
  const prefix = /^(?:please |could you |can you )?(summarize|explain|translate|rewrite|define) /i;
  const match = prefix.exec(text);
  const core = match ? match[1].toLowerCase() + " " + text.slice(match[0].length) : text;
  if (!match || core.length < 24) return null;
  const tokens = text.toLowerCase().match(/\p{L}+|\p{N}+|[^\s]/gu) ?? [];
  const vector = {};
  for (const token of tokens) {
    const key = sha(token).slice(0, 16);
    vector[key] = (vector[key] ?? 0) + 1;
  }
  return { key: sha(core), vector };
}

export function cacheSimilarity(left, right) {
  const keys = Object.keys(left);
  const dot = keys.reduce((sum, key) => sum + left[key] * (right[key] ?? 0), 0);
  const norm = (vector) => Math.sqrt(Object.values(vector).reduce((sum, value) => sum + value ** 2, 0));
  return dot / (norm(left) * norm(right));
}

export function cacheRequest(request, policy, projectId, workspaceId, workspace, routes, quality, speed) {
  if (!request || !policy || request.structured || request.imageCount || request.toolConfig) return null;
  const last = request.messages.at(-1);
  const instructions = request.messages.slice(0, -1);
  if (last?.role !== "user" || instructions.some(({ role }) => role !== "system" && role !== "developer") ||
      Buffer.byteLength(last.content) > 4096) return null;
  const prompt = embedCachePrompt(last.content);
  if (!prompt) return null;
  // The cursor changes on normal NVIDIA traffic and is not configuration.
  const { nvidia_cursor: _cursor, ...settings } = workspace;
  const policyKey = sha(JSON.stringify([embeddingVersion, policy.epoch, instructions,
    request.model, request.maxTokens, routes.map(({ provider, model }) => [provider, model]),
    settings, quality, speed, "text"]));
  return { projectId, workspaceId, epoch: policy.epoch, policyKey, prompt };
}

export function cachePartition(cache, provider, model, encryptedKey) {
  return sha(JSON.stringify([cache.policyKey, provider, model, encryptedKey]));
}

export async function findCacheEntry(db, cache, partition) {
  const { rows: [row] } = await db.query(
    `SELECT c.embedding,c.content FROM semantic_cache_entries c
     JOIN projects p ON p.id=c.project_id AND p.workspace_id=c.workspace_id
     WHERE c.workspace_id=$1 AND c.project_id=$2 AND c.partition_key=$3 AND c.prompt_key=$4
       AND c.expires_at>now() AND p.semantic_cache_enabled AND p.semantic_cache_epoch=$5`,
    [cache.workspaceId, cache.projectId, partition, cache.prompt.key, cache.epoch],
  );
  return row && cacheSimilarity(cache.prompt.vector, row.embedding) >= cacheSimilarityThreshold
    ? row.content : undefined;
}

export async function storeCacheEntry(db, cache, partition, result) {
  if (result.finishReason !== "stop" || typeof result.content !== "string" ||
      Buffer.byteLength(result.content) > 32768) return;
  await db.query(
    `INSERT INTO semantic_cache_entries(workspace_id,project_id,partition_key,prompt_key,embedding,content,expires_at)
     SELECT workspace_id,id,$3,$4,$5,$6,now()+interval '15 minutes' FROM projects
     WHERE workspace_id=$1 AND id=$2 AND semantic_cache_enabled AND semantic_cache_epoch=$7
     FOR SHARE
     ON CONFLICT (workspace_id,project_id,partition_key,prompt_key) DO UPDATE SET
       embedding=EXCLUDED.embedding,content=EXCLUDED.content,expires_at=EXCLUDED.expires_at`,
    [cache.workspaceId, cache.projectId, partition, cache.prompt.key, cache.prompt.vector, result.content, cache.epoch],
  );
}

export async function clearProjectCache(db, workspaceId, projectId, enabled = null) {
  // Two statements under one row lock see writes that finished before invalidation.
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const { rowCount } = await client.query(
      `UPDATE projects SET semantic_cache_epoch=semantic_cache_epoch+1,
         semantic_cache_enabled=coalesce($3,semantic_cache_enabled) WHERE workspace_id=$1 AND id=$2`,
      [workspaceId, projectId, enabled],
    );
    if (rowCount) await client.query(
      "DELETE FROM semantic_cache_entries WHERE workspace_id=$1 AND project_id=$2",
      [workspaceId, projectId],
    );
    await client.query("COMMIT");
    return rowCount === 1;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function purgeExpiredCache(db) {
  const { rowCount } = await db.query(
    `DELETE FROM semantic_cache_entries c USING (
       SELECT workspace_id,project_id,partition_key,prompt_key
       FROM semantic_cache_entries WHERE expires_at<=now()
       ORDER BY expires_at LIMIT 500 FOR UPDATE SKIP LOCKED
     ) expired
     WHERE (c.workspace_id,c.project_id,c.partition_key,c.prompt_key)=
       (expired.workspace_id,expired.project_id,expired.partition_key,expired.prompt_key)`,
  );
  return rowCount;
}
