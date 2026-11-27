import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createConversation, purgeExpiredConversations } from "../../lib/conversations.js";
import { disposableDatabase, importRoute } from "./fixtures.js";

test("project-scoped conversation resources", { timeout: 180_000 }, async (t) => {
  const { db, url, closeWithDatabase } = await disposableDatabase(t);
  process.env.DATABASE_URL = url;
  const { pool } = await import("../../lib/db.js");
  closeWithDatabase(pool);
  const { createKey } = await import("../../lib/api-keys.js");
  const { GET, DELETE } = await importRoute("v1/multi-llm/conversations/[id]/route.js");
  const { GET: list } = await importRoute("v1/multi-llm/conversations/[id]/messages/route.js");

  async function project(name) {
    const { rows: [row] } = await db.query("INSERT INTO projects(name) VALUES ($1) RETURNING id", [name]);
    return { id: row.id, key: await createKey(db, row.id, 1) };
  }
  const owner = await project("owner");
  const other = await project("other");
  const { id } = await createConversation(db, owner.id);
  const empty = await createConversation(db, owner.id);
  const positions = ["0", "2", "7", "9007199254740993", "9223372036854775807"];
  for (const position of positions) {
    await db.query("INSERT INTO conversation_messages(conversation_id, position, message) VALUES ($1, $2, $3)",
      [id, position, { role: "user", content: "Message " + position }]);
  }
  await db.query(
    `INSERT INTO conversation_turns(conversation_id, idempotency_key, request_hash, state, result)
     VALUES ($1, 'key', 'hash', 'completed', '{}'::jsonb)`, [id],
  );
  await db.query("UPDATE conversations SET revision=3 WHERE id=$1", [id]);

  function call(handler, target = id, key = owner.key, suffix = "", method = "GET") {
    return handler(new Request("http://localhost/v1/multi-llm/conversations/" + target + suffix, {
      method,
      headers: key ? { Authorization: "Bearer " + key } : {},
    }), { params: Promise.resolve({ id: target }) });
  }
  function messages(suffix, target = id) {
    return call(list, target, owner.key, "/messages" + suffix);
  }

  await t.test("returns metadata and denies cross-project access and malformed UUIDs", async () => {
    const response = await call(GET);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.ok(response.headers.has("x-request-id"));
    const body = await response.json();
    assert.deepEqual(Object.keys(body).sort(), ["created_at", "expires_at", "id", "revision", "updated_at"]);
    assert.equal(body.id, id);
    assert.equal(body.revision, 3);
    for (const [handler, suffix, method] of [[GET, "", "GET"], [list, "/messages", "GET"], [DELETE, "", "DELETE"]]) {
      assert.equal((await call(handler, id, null, suffix, method)).status, 401);
      for (const [target, key] of [[id, other.key], [randomUUID(), owner.key], ["bad-id", owner.key]]) {
        assert.equal((await call(handler, target, key, suffix, method)).status, 404);
      }
    }
  });

  await t.test("paginates sparse bigint positions without skips or duplicates", async () => {
    let cursor = null;
    const seen = [];
    do {
      const response = await messages("?limit=2" + (cursor === null ? "" : "&after=" + cursor));
      assert.equal(response.status, 200);
      const page = await response.json();
      assert.equal(page.has_more, page.next_cursor !== null);
      for (const record of page.messages) {
        assert.deepEqual(record.message, { role: "user", content: "Message " + record.position });
        assert.ok(Number.isFinite(Date.parse(record.created_at)));
        seen.push(record.position);
      }
      cursor = page.next_cursor;
      assert.ok(seen.length <= positions.length);
    } while (cursor !== null);
    assert.deepEqual(seen, positions);
    for (const response of [await messages("", empty.id), await messages("?after=" + positions.at(-1))]) {
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { messages: [], next_cursor: null, has_more: false });
    }
    await db.query(
      `INSERT INTO conversation_messages(conversation_id, position, message)
       SELECT $1, position, '{"role":"user","content":"fixture"}'::jsonb
       FROM generate_series(0, 50) AS position`, [empty.id],
    );
    const page = await (await messages("", empty.id)).json();
    assert.equal(page.messages.length, 50);
    assert.equal(page.next_cursor, "49");
    assert.equal(page.has_more, true);
    for (const [query, field] of [
      ["?limit=101", "limit"], ["?limit=1&limit=2", "limit"],
      ["?after=9223372036854775808", "after"], ["?after=", "after"], ["?after=0&after=1", "after"],
    ]) {
      const response = await messages(query);
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error.param, field);
    }
  });

  await t.test("expires immediately and purges one bounded batch across projects", async () => {
    const second = await createConversation(db, other.id);
    await db.query("UPDATE conversations SET expires_at=now()-interval '2 hours' WHERE id=$1", [id]);
    await db.query("UPDATE conversations SET expires_at=now()-interval '1 hour' WHERE id=$1", [second.id]);
    assert.equal((await call(GET)).status, 404);
    assert.equal((await messages("")).status, 404);
    assert.equal((await call(DELETE, id, owner.key, "", "DELETE")).status, 404);
    assert.equal(await purgeExpiredConversations(db, 1), 1);
    assert.equal((await db.query("SELECT id FROM conversations WHERE id=$1", [id])).rowCount, 0);
    assert.equal((await db.query("SELECT id FROM conversations WHERE id=$1", [second.id])).rowCount, 1);
    for (const table of ["conversation_messages", "conversation_turns"]) {
      assert.equal((await db.query("SELECT 1 FROM " + table + " WHERE conversation_id=$1", [id])).rowCount, 0);
    }
    const script = fileURLToPath(new URL("../../scripts/purge-conversations.mjs", import.meta.url));
    const output = execFileSync(process.execPath, [script, "1"], { encoding: "utf8", timeout: 5000 });
    assert.deepEqual(JSON.parse(output), { deleted: 1 });
    assert.equal(await purgeExpiredConversations(db, 1), 0);
  });

  await t.test("owner can delete an active conversation and its message history", async () => {
    const response = await call(DELETE, empty.id, owner.key, "", "DELETE");
    assert.equal(response.status, 204);
    assert.equal(await response.text(), "");
    assert.equal((await call(GET, empty.id)).status, 404);
    assert.equal((await messages("", empty.id)).status, 404);
    assert.equal((await db.query("SELECT 1 FROM conversation_messages WHERE conversation_id=$1", [empty.id])).rowCount, 0);
  });
});
