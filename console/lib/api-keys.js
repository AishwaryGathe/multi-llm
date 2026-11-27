import { randomBytes } from "node:crypto";
import { defaultWorkspaceId } from "./workspaces.js";
import { digest } from "./db.js";

function newSecret() {
  const secret = "gm_" + randomBytes(32).toString("hex");
  return { secret, prefix: secret.slice(0, 11), hash: digest(secret) };
}

export function authenticateProductRequest(db, request) {
  const secret = /^Bearer (\S+)$/i.exec(request.headers.get("authorization") || "")?.[1];
  return secret ? authenticateKey(db, secret) : Promise.resolve(undefined);
}

export async function authenticateKey(db, secret, workspaceId = null) {
  const { rows: [key] } = await db.query(
    `UPDATE api_keys k SET last_used_at=GREATEST(k.last_used_at,clock_timestamp())
     FROM projects p WHERE p.id=k.project_id AND k.digest=$1 AND k.revoked_at IS NULL
       AND (k.expires_at IS NULL OR k.expires_at > clock_timestamp())
       AND ($2::uuid IS NULL OR p.workspace_id=$2)
     RETURNING k.id,k.project_id,p.workspace_id`,
    [digest(secret), workspaceId],
  );
  return key;
}

export async function createKey(db, projectId, days, workspaceId = defaultWorkspaceId) {
  const { secret, prefix, hash } = newSecret();
  const { rowCount } = await db.query(
    `INSERT INTO api_keys(project_id,prefix,digest,expires_at)
     SELECT id,$2,$3,now()+$4::integer*interval '1 day' FROM projects
     WHERE id=$1 AND workspace_id=$5`,
    [projectId, prefix, hash, days, workspaceId],
  );
  if (!rowCount) throw new Error("Project not found");
  return secret;
}

export async function replaceKey(db, projectId, keyId, overlapHours, workspaceId = defaultWorkspaceId) {
  const { secret, prefix, hash } = newSecret();
  const { rowCount } = await db.query(
    `WITH prior AS (
       SELECT k.id,k.expires_at FROM api_keys k JOIN projects p ON p.id=k.project_id
       WHERE k.id=$1 AND k.project_id=$2 AND p.workspace_id=$6
         AND k.revoked_at IS NULL AND k.rotated_at IS NULL
         AND (k.expires_at IS NULL OR k.expires_at > clock_timestamp())
       FOR UPDATE OF k
     ), retired AS (
       UPDATE api_keys k SET rotated_at=clock_timestamp(),
         expires_at=LEAST(prior.expires_at,clock_timestamp()+$3::integer*interval '1 hour')
       FROM prior WHERE k.id=prior.id
       RETURNING prior.id,prior.expires_at
     )
     INSERT INTO api_keys(project_id,prefix,digest,expires_at,replaces_key_id)
     SELECT $2,$4,$5,expires_at,id FROM retired`,
    [keyId, projectId, overlapHours, prefix, hash, workspaceId],
  );
  if (!rowCount) throw new Error("This key is no longer eligible for rotation.");
  return secret;
}
