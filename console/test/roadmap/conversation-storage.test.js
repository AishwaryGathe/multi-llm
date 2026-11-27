import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createConversation } from "../../lib/conversations.js";
import { applyMigrations, disposableDatabase, importRoute } from "./fixtures.js";

async function project(db, name) {
  const { rows: [row] } = await db.query(
    "INSERT INTO projects(name) VALUES ($1) RETURNING id", [name],
  );
  return row.id;
}

function assertConversation(conversation) {
  assert.deepEqual(Object.keys(conversation).sort(),
    ["created_at", "expires_at", "id", "revision", "updated_at"]);
  assert.match(conversation.id, /^[\da-f-]{36}$/);
  assert.equal(conversation.revision, 0);
  const created = new Date(conversation.created_at).getTime();
  assert.equal(new Date(conversation.updated_at).getTime(), created);
  assert.equal(new Date(conversation.expires_at).getTime() - created, 30 * 24 * 60 * 60 * 1000);
}

test("conversation tables work on a fresh database", { timeout: 180_000 }, async (t) => {
  const { db } = await disposableDatabase(t);
  const projectId = await project(db, "fresh install");
  const conversation = await createConversation(db, projectId);
  assertConversation(conversation);

  await db.query(
    "INSERT INTO conversation_messages(conversation_id, position, message) VALUES ($1, 0, $2)",
    [conversation.id, { role: "user", content: "Hello" }],
  );
  await assert.rejects(db.query(
    "INSERT INTO conversation_messages(conversation_id, position, message) VALUES ($1, 0, $2)",
    [conversation.id, { role: "assistant", content: "Duplicate position" }],
  ), { code: "23505" });

  await db.query(
    `INSERT INTO conversation_turns(conversation_id, idempotency_key, request_hash, state, lease_expires_at)
     VALUES ($1, 'request-key', 'fixture-hash', 'in_progress', now() + interval '30 seconds')`,
    [conversation.id],
  );
  await assert.rejects(db.query(
    `INSERT INTO conversation_turns(conversation_id, idempotency_key, request_hash, state, result)
     VALUES ($1, 'request-key', 'fixture-hash', 'completed', '{}'::jsonb)`,
    [conversation.id],
  ), { code: "23505" });

  await db.query("DELETE FROM conversations WHERE id=$1", [conversation.id]);
  for (const table of ["conversation_messages", "conversation_turns"]) {
    const { rowCount } = await db.query("SELECT 1 FROM " + table + " WHERE conversation_id=$1",
      [conversation.id]);
    assert.equal(rowCount, 0);
  }
});

test("upgrading from migration 14 preserves keys and enables conversation creation", {
  timeout: 180_000,
}, async (t) => {
  const { db, url, closeWithDatabase } = await disposableDatabase(t, { through: 14 });
  const projectId = await project(db, "existing project");
  const otherProjectId = await project(db, "other project");
  const token = "fixture-existing-product-key";
  const { rows: [key] } = await db.query(
    "INSERT INTO api_keys(project_id, prefix, digest) VALUES ($1, $2, $3) RETURNING *",
    [projectId, "fixture", createHash("sha256").update(token).digest("hex")],
  );
  const { rows: beforeProjects } = await db.query("SELECT * FROM projects ORDER BY id");
  const { rows: [before] } = await db.query("SELECT to_regclass('conversations') AS name");
  assert.equal(before.name, null);

  await db.query(await readFile(new URL("../../db/15-conversations.sql", import.meta.url), "utf8"));
  const { rows: afterProjects } = await db.query("SELECT * FROM projects ORDER BY id");
  const { rows: [afterKey] } = await db.query("SELECT * FROM api_keys WHERE id=$1", [key.id]);
  assert.deepEqual(afterProjects, beforeProjects);
  assert.deepEqual(afterKey, key);

  await applyMigrations(db, { after: 15 });
  process.env.DATABASE_URL = url;
  const { pool } = await import("../../lib/db.js");
  closeWithDatabase(pool);
  const { createKey } = await import("../../lib/api-keys.js");
  const { POST } = await importRoute("v1/multi-llm/conversations/route.js");
  const otherToken = await createKey(db, otherProjectId, 1);
  const revokedToken = await createKey(db, otherProjectId, 1);
  const expiredToken = await createKey(db, otherProjectId, -1);
  await db.query("UPDATE api_keys SET revoked_at=now() WHERE digest=$1",
    [createHash("sha256").update(revokedToken).digest("hex")]);

  function create(token, body, type = "application/json") {
    const headers = token ? { Authorization: "Bearer " + token } : {};
    if (body !== undefined && type) headers["Content-Type"] = type;
    return POST(new Request("http://localhost/v1/multi-llm/conversations", {
      method: "POST", headers, body, duplex: "half",
    }));
  }

  await t.test("unauthorized requests write no keys or conversations", async () => {
    const { rows: before } = await db.query("SELECT id, last_used_at FROM api_keys ORDER BY id");
    for (const invalidToken of [undefined, "invalid-key", revokedToken, expiredToken]) {
      const response = await create(invalidToken, "{}");
      assert.equal(response.status, 401);
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      assert.ok(response.headers.has("x-request-id"));
      assert.equal((await response.json()).error.type, "authentication_error");
    }
    assert.equal((await db.query("SELECT 1 FROM conversations")).rowCount, 0);
    const { rows: after } = await db.query("SELECT id, last_used_at FROM api_keys ORDER BY id");
    assert.deepEqual(after, before);
  });

  await t.test("malformed bodies and attempted ownership overrides create no conversations", async () => {
    for (const [body, type, status] of [
      [JSON.stringify({ project_id: otherProjectId }), "application/json", 400],
      ["[", "application/json", 400],
      ["{}", "text/plain", 415],
    ]) {
      assert.equal((await create(token, body, type)).status, status);
    }
    assert.equal((await db.query("SELECT 1 FROM conversations")).rowCount, 0);
  });

  await t.test("existing and new product keys create empty conversations under their own projects", async () => {
    const emptyStream = new ReadableStream({ start(controller) { controller.close(); } });
    for (const [productToken, body, owner, type] of [
      [token, undefined, projectId],
      [token, emptyStream, projectId, null],
      [otherToken, "{}", otherProjectId],
    ]) {
      const response = await create(productToken, body, type);
      assert.equal(response.status, 201);
      assert.ok(response.headers.has("x-request-id"));
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      const conversation = await response.json();
      assertConversation(conversation);
      const { rows: [row] } = await db.query("SELECT project_id FROM conversations WHERE id=$1",
        [conversation.id]);
      assert.equal(row.project_id, owner);
    }
    for (const table of ["conversation_messages", "conversation_turns", "calls"]) {
      assert.equal((await db.query("SELECT 1 FROM " + table)).rowCount, 0);
    }
  });
});
