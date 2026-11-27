import { pool } from "../lib/db.js";
import {
  decryptProviderKey, encryptProviderKey, storedProviderKeys,
} from "../lib/provider-credentials.js";

const legacy = {
  gemma: process.env.HF_TOKEN,
  nvidia: process.env.NVIDIA_API_KEY,
  inception: process.env.INCEPTION_API_KEY,
};

const db = await pool.connect();
try {
  await db.query("BEGIN");
  for (const [provider, key] of Object.entries(legacy)) {
    if (!key?.trim()) continue;
    await db.query(
      "INSERT INTO provider_credentials(provider,encrypted_key) VALUES ($1,$2) ON CONFLICT DO NOTHING",
      [provider, encryptProviderKey(provider, key.trim())],
    );
  }
  const stored = await storedProviderKeys(db);
  const imported = [];
  for (const [provider, key] of Object.entries(legacy)) {
    if (!key?.trim()) continue;
    if (decryptProviderKey(provider, stored.get(provider)) !== key.trim())
      throw new Error("The saved " + provider + " key differs from the environment value.");
    imported.push(provider);
  }
  await db.query("COMMIT");
  console.log(imported.length ? "Verified database import for " + imported.join(", ") : "No legacy provider keys to import.");
} catch (error) {
  await db.query("ROLLBACK");
  console.error("Provider key import failed.", error.message);
  process.exitCode = 1;
} finally {
  db.release();
  await pool.end();
}
