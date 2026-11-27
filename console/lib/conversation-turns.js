const historyByteLimit = 65536;

async function transaction(pool, work) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const result = await work(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}

async function lockConversation(db, { id, projectId }) {
  const { rows: [row] } = await db.query(
    `SELECT revision FROM conversations
     WHERE id=$1 AND project_id=$2 AND expires_at > clock_timestamp()
     FOR UPDATE`, [id, projectId],
  );
  return row?.revision;
}

export function claimConversationTurn(pool, turn) {
  const { id, key, hash, expectedRevision } = turn;
  return transaction(pool, async (db) => {
    const revision = await lockConversation(db, turn);
    if (revision === undefined) return { missing: true };
    const { rows: [prior] } = await db.query(
      `SELECT request_hash, state, result FROM conversation_turns
       WHERE conversation_id=$1 AND idempotency_key=$2`, [id, key],
    );
    if (prior && prior.request_hash !== hash) return { conflict: true };
    if (prior?.state === "completed") return { replay: prior.result };
    if (revision !== String(expectedRevision)) return { conflict: true };
    const { rowCount: busy } = await db.query(
      `SELECT 1 FROM conversation_turns
       WHERE conversation_id=$1 AND state='in_progress' AND lease_expires_at > clock_timestamp()
       LIMIT 1`, [id],
    );
    if (busy) return { conflict: true };

    const { rows: [size] } = await db.query(
      `SELECT coalesce(sum(octet_length(message::text)),0) AS bytes
       FROM conversation_messages WHERE conversation_id=$1`, [id],
    );
    if (Number(size.bytes) > historyByteLimit) return { context: true };
    const { rows } = await db.query(
      "SELECT message FROM conversation_messages WHERE conversation_id=$1 ORDER BY position", [id],
    );
    const { rows: [claim] } = await db.query(
      `INSERT INTO conversation_turns(conversation_id,idempotency_key,request_hash,state,lease_expires_at)
       VALUES ($1,$2,$3,'in_progress',clock_timestamp() + interval '200 seconds')
       ON CONFLICT (conversation_id,idempotency_key) DO UPDATE
       SET state='in_progress', lease_expires_at=EXCLUDED.lease_expires_at
       RETURNING lease_expires_at::text AS lease`, [id, key, hash],
    );
    // Keep PostgreSQL microseconds for the fence. JS Date would round them.
    return { lease: claim.lease, messages: rows.map(({ message }) => message) };
  });
}

export function commitConversationTurn(pool, turn, lease, messages, result) {
  const { id, key, expectedRevision } = turn;
  return transaction(pool, async (db) => {
    if (await lockConversation(db, turn) !== String(expectedRevision)) return false;
    const { rowCount } = await db.query(
      `UPDATE conversation_turns SET state='completed', lease_expires_at=NULL, result=$4
       WHERE conversation_id=$1 AND idempotency_key=$2 AND state='in_progress'
         AND lease_expires_at=$3::timestamptz AND lease_expires_at > clock_timestamp()`,
      [id, key, lease, result],
    );
    if (!rowCount) return false;

    await db.query(
      `INSERT INTO conversation_messages(conversation_id, position, message)
       SELECT $1, prior.position + item.ordinality, item.message
       FROM (SELECT coalesce(max(position),-1) AS position FROM conversation_messages WHERE conversation_id=$1) prior
       CROSS JOIN jsonb_array_elements($2::jsonb) WITH ORDINALITY AS item(message, ordinality)`,
      [id, JSON.stringify(messages)],
    );
    await db.query(
      `UPDATE conversations SET revision=revision+1, updated_at=statement_timestamp(),
         expires_at=statement_timestamp() + interval '720 hours' WHERE id=$1`, [id],
    );
    return true;
  });
}

export async function failConversationTurn(db, { id, key }, lease) {
  await db.query(
    `UPDATE conversation_turns SET state='failed', lease_expires_at=NULL
     WHERE conversation_id=$1 AND idempotency_key=$2 AND state='in_progress'
       AND lease_expires_at=$3::timestamptz`, [id, key, lease],
  );
}
