import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { builtInPrincipalId, defaultWorkspaceId, workspaceRole } from "./workspaces.js";
import { pool } from "./db.js";

export const sessionCookie = "multi_llm_session";
export const sessionSeconds = 12 * 60 * 60;

const hash = (value) => createHash("sha256").update(value).digest();
const tokenPattern = /^[a-zA-Z0-9_-]{43}$/;

export function validAdminCredentials(username, password) {
  const configured = process.env.ADMIN_PASSWORD;
  return Boolean(configured && typeof username === "string" && typeof password === "string" &&
    timingSafeEqual(hash(username + "\0" + password), hash(builtInPrincipalId + "\0" + configured)));
}

function digestToken(token) {
  const password = process.env.ADMIN_PASSWORD;
  if (!password || !tokenPattern.test(token ?? "")) return null;
  return createHmac("sha256", password).update("multi-llm-session:" + token).digest("hex");
}

export async function isAdmin(token, workspaceId = defaultWorkspaceId) {
  const digest = digestToken(token);
  if (!digest) return false;
  const { rows: [session] } = await pool.query(
    "SELECT principal_id FROM console_sessions WHERE digest=$1 AND expires_at>now()", [digest],
  );
  if (!session) return false;
  const role = await workspaceRole(pool, workspaceId, session.principal_id);
  return role === "owner" || role === "admin";
}

export async function reserveLoginAttempt() {
  const { rowCount } = await pool.query(
    `INSERT INTO console_login_limit(singleton,attempts,window_until)
     VALUES (true,1,now()+interval '5 minutes')
     ON CONFLICT (singleton) DO UPDATE SET
       attempts=CASE WHEN console_login_limit.window_until<=now() THEN 1 ELSE console_login_limit.attempts+1 END,
       window_until=CASE WHEN console_login_limit.window_until<=now() THEN now()+interval '5 minutes'
                         ELSE console_login_limit.window_until END
     WHERE console_login_limit.window_until<=now() OR console_login_limit.attempts<10
     RETURNING singleton`,
  );
  return rowCount === 1;
}

export async function createAdminSession(prior) {
  const token = randomBytes(32).toString("base64url");
  await pool.query(
    `WITH removed AS (
       DELETE FROM console_sessions WHERE expires_at<=now() OR digest=$3
     ), cleared AS (
       DELETE FROM console_login_limit WHERE singleton
     )
     INSERT INTO console_sessions(digest,expires_at,principal_id) VALUES ($1,now()+$2::integer*interval '1 second',$4)`,
    [digestToken(token), sessionSeconds, digestToken(prior), builtInPrincipalId],
  );
  return token;
}

export async function endAdminSession(token) {
  const digest = digestToken(token);
  if (digest) await pool.query("DELETE FROM console_sessions WHERE digest=$1", [digest]);
}
