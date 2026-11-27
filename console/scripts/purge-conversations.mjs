import { purgeExpiredConversations } from "../lib/conversations.js";
import { pool } from "../lib/db.js";

try {
  const batchSize = process.argv[2] === undefined ? undefined : Number(process.argv[2]);
  const deleted = await purgeExpiredConversations(pool, batchSize);
  console.log(JSON.stringify({ deleted }));
} finally {
  await pool.end();
}
