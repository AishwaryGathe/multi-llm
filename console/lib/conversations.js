const metadata = "id, revision, created_at, updated_at, expires_at";
const active = "id=$1 AND project_id=$2 AND expires_at > statement_timestamp()";

function serializeConversation(row) {
  return { ...row, revision: Number(row.revision) };
}

export async function createConversation(db, projectId) {
  const { rows: [row] } = await db.query(
    `INSERT INTO conversations(project_id) VALUES ($1) RETURNING ${metadata}`,
    [projectId],
  );
  return serializeConversation(row);
}

export async function getConversation(db, id, projectId) {
  const { rows: [row] } = await db.query(
    `SELECT ${metadata} FROM conversations WHERE ${active}`,
    [id, projectId],
  );
  return row && serializeConversation(row);
}

export async function deleteConversation(db, id, projectId) {
  const { rowCount } = await db.query(
    `DELETE FROM conversations WHERE ${active}`,
    [id, projectId],
  );
  return rowCount === 1;
}

export async function listConversationMessages(db, id, projectId, after, limit) {
  // The lateral join retains a parent row for an empty page and checks
  // ownership, expiration and pagination in the same database snapshot.
  const { rows } = await db.query(
    `SELECT page.position, page.message, page.created_at
     FROM conversations c
     LEFT JOIN LATERAL (
       SELECT position, message, created_at
       FROM conversation_messages
       WHERE conversation_id=c.id AND position > $3::bigint
       ORDER BY position
       LIMIT $4
     ) page ON true
     WHERE ${active}
     ORDER BY page.position`,
    [id, projectId, after, limit + 1],
  );
  if (!rows.length) return undefined;
  const hasMore = rows.length > limit;
  const messages = rows[0].position === null ? [] : rows.slice(0, limit);
  return { messages, next_cursor: hasMore ? messages.at(-1).position : null, has_more: hasMore };
}

export async function purgeExpiredConversations(db, limit = 100) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000)
    throw new RangeError("Purge batch size must be an integer from 1 to 1000");
  const { rowCount } = await db.query(
    `WITH expired AS (
       SELECT id FROM conversations
       WHERE expires_at <= statement_timestamp()
       ORDER BY expires_at, id
       LIMIT $1
       FOR UPDATE SKIP LOCKED
     )
     DELETE FROM conversations c USING expired WHERE c.id=expired.id`,
    [limit],
  );
  return rowCount;
}
