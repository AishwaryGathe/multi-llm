import { defaultWorkspaceId } from "./workspaces.js";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export function credentialStorageReady() {
  return /^[a-f0-9]{64}$/i.test(process.env.PROVIDER_CREDENTIALS_KEY ?? "");
}

function encryptionKey() {
  if (!credentialStorageReady()) throw new Error("Provider credential storage is not configured.");
  return Buffer.from(process.env.PROVIDER_CREDENTIALS_KEY, "hex");
}

function credentialAad(provider, workspaceId) {
  return Buffer.from(workspaceId === defaultWorkspaceId ? provider : workspaceId + ":" + provider);
}

export function encryptProviderKey(provider, secret, workspaceId = defaultWorkspaceId) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), nonce);
  cipher.setAAD(credentialAad(provider, workspaceId));
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString("base64");
}

export function decryptProviderKey(provider, envelope, workspaceId = defaultWorkspaceId) {
  const bytes = Buffer.from(envelope, "base64");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), bytes.subarray(0, 12));
  decipher.setAAD(credentialAad(provider, workspaceId));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
}

export async function providerCredentialStatus(db, workspaceId = defaultWorkspaceId) {
  const { rows } = await db.query("SELECT provider,verified_at,account_id FROM provider_credentials WHERE workspace_id=$1", [workspaceId]);
  return new Map(rows.map((row) => [row.provider, row]));
}

export async function storedProviderCredentials(db, workspaceId = defaultWorkspaceId) {
  const { rows } = await db.query("SELECT provider,encrypted_key,account_id FROM provider_credentials WHERE workspace_id=$1", [workspaceId]);
  return new Map(rows.map((row) => [row.provider, row]));
}

export async function storedProviderKeys(db, workspaceId = defaultWorkspaceId) {
  const rows = await storedProviderCredentials(db, workspaceId);
  return new Map([...rows].map(([provider, row]) => [provider, row.encrypted_key]));
}

export async function readProviderCredential(db, workspaceId, provider) {
  const { rows: [stored] } = await db.query(
    "SELECT encrypted_key,account_id FROM provider_credentials WHERE workspace_id=$1 AND provider=$2",
    [workspaceId, provider],
  );
  return stored;
}

export async function saveProviderCredential(db, workspaceId, provider, { key, accountId = null }) {
  await db.query(
    `WITH saved AS (
       INSERT INTO provider_credentials(workspace_id,provider,encrypted_key,account_id,verified_at)
       VALUES ($1,$2,$3,$4,now())
       ON CONFLICT (workspace_id,provider) DO UPDATE SET encrypted_key=excluded.encrypted_key,
         account_id=excluded.account_id,updated_at=now(),verified_at=excluded.verified_at RETURNING provider
     )
     DELETE FROM provider_cooldowns WHERE workspace_id=$1 AND provider IN (SELECT provider FROM saved) AND model='*'`,
    [workspaceId, provider, encryptProviderKey(provider, key, workspaceId), accountId],
  );
}

export async function markProviderVerified(db, workspaceId, provider, envelope) {
  const { rowCount } = await db.query(
    "UPDATE provider_credentials SET verified_at=now() WHERE workspace_id=$1 AND provider=$2 AND encrypted_key=$3",
    [workspaceId, provider, envelope],
  );
  return rowCount === 1;
}
