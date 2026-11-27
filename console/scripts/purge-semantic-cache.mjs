import { pool } from "../lib/db.js";
import { purgeExpiredCache } from "../lib/semantic-cache.js";

try {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  console.log(JSON.stringify({ deleted: await purgeExpiredCache(pool) }));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
