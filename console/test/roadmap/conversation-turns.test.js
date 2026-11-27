import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { createConversation } from "../../lib/conversations.js";
import { disposableDatabase, importRoute, stubProvider } from "./fixtures.js";

const deployment = { provider: "groq", model: "openai/gpt-oss-20b" };
const user = (content) => ({ role: "user", content });
const assistant = (content) => ({ role: "assistant", content });

test("nonstreaming conversation turns", { timeout: 180_000 }, async (t) => {
  const { db, url, closeWithDatabase } = await disposableDatabase(t);
  let reject = false;
  let hold;
  const stub = await stubProvider(t, (_body, response) => {
    function complete() {
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        choices: [{ message: { content: "Ada" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 20, completion_tokens: 2 },
      }));
    }
    if (reject) response.writeHead(500).end("stub failure");
    else if (hold) { const resume = hold; hold = undefined; resume(complete); }
    else complete();
  });
  function pauseUpstream() {
    return new Promise((resolve) => { hold = resolve; });
  }
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input, init) => {
    assert.equal(input, stub.url);
    return fetch(input, init);
  });

  process.env.DATABASE_URL = url;
  process.env.PROVIDER_CREDENTIALS_KEY = randomBytes(32).toString("hex");
  const { providers } = await import("../../lib/provider-config.js");
  providers.groq.url = stub.url;
  const { pool } = await import("../../lib/db.js");
  closeWithDatabase(pool);
  const { createKey } = await import("../../lib/api-keys.js");
  const { encryptProviderKey } = await import("../../lib/provider-credentials.js");
  const { POST } = await importRoute("v1/multi-llm/conversations/[id]/turns/route.js");
  await db.query("INSERT INTO provider_credentials(provider, encrypted_key) VALUES ($1,$2)",
    ["groq", encryptProviderKey("groq", "fixture-key")]);

  async function setup() {
    const { rows: [project] } = await db.query(
      "INSERT INTO projects(name,routing_models,concurrent_requests) VALUES ('turns',$1,2) RETURNING id",
      [JSON.stringify([deployment])],
    );
    return { key: await createKey(db, project.id, 1), ...(await createConversation(db, project.id)) };
  }

  function submit(conversation, key, revision, message, options = {}, auth = conversation.key) {
    const headers = { "Content-Type": "application/json", Authorization: "Bearer " + auth };
    if (key !== null) headers["Idempotency-Key"] = key;
    return POST(new Request("http://localhost/v1/multi-llm/conversations/" + conversation.id + "/turns", {
      method: "POST", headers, body: JSON.stringify({ expected_revision: revision, message, ...options }),
    }), { params: Promise.resolve({ id: conversation.id }) });
  }

  async function history(id) {
    const { rows } = await db.query(
      "SELECT message FROM conversation_messages WHERE conversation_id=$1 ORDER BY position", [id],
    );
    return rows.map(({ message }) => message);
  }

  async function revision(id) {
    const { rows: [row] } = await db.query("SELECT revision FROM conversations WHERE id=$1", [id]);
    return row.revision;
  }

  await t.test("one concurrent turn commits and the same key replays without dispatch", async () => {
    const conversation = await setup();
    const ready = pauseUpstream();
    const message = user("My name is Ada.");
    const pending = submit(conversation, "first", 0, message);
    const resume = await ready;
    try {
      assert.equal((await submit(conversation, "first", 0, message)).status, 409);
      assert.equal((await submit(conversation, "competing", 0, user("Other"))).status, 409);
    } finally {
      resume();
    }
    const response = await pending;
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.conversation_id, conversation.id);
    assert.equal(result.revision, 1);
    assert.deepEqual(result.completion.choices[0].message, assistant("Ada"));
    assert.deepEqual(await history(conversation.id), [message, assistant("Ada")]);
    const count = stub.requests.length;

    const replay = await submit(conversation, "first", 0, message);
    assert.equal(replay.status, 200);
    assert.equal(replay.headers.get("x-request-id"), response.headers.get("x-request-id"));
    assert.deepEqual(await replay.json(), result);
    assert.equal((await submit(conversation, "first", 0, user("Changed"))).status, 409);
    assert.equal((await submit(conversation, "stale", 0, message)).status, 409);
    assert.equal(stub.requests.length, count);
    const { rows: [audit] } = await db.query("SELECT status,error_message FROM calls WHERE id=$1",
      [response.headers.get("x-request-id")]);
    assert.deepEqual(audit, { status: 200, error_message: null });

    const followup = user("What is my name?");
    const next = await submit(conversation, "followup", 1, followup, { max_completion_tokens: 2048 });
    assert.equal(next.status, 200);
    assert.equal((await next.json()).revision, 2);
    assert.deepEqual(stub.requests.at(-1).body.messages, [message, assistant("Ada"), followup]);
    assert.equal(stub.requests.at(-1).body.max_completion_tokens, 2048);
    assert.deepEqual(await history(conversation.id), [message, assistant("Ada"), followup, assistant("Ada")]);
    const { rows: [retention] } = await db.query(
      "SELECT expires_at - updated_at = interval '720 hours' AS refreshed FROM conversations WHERE id=$1",
      [conversation.id],
    );
    assert.equal(retention.refreshed, true);
  });

  await t.test("failed inference leaves history and revision intact and allows an identical retry", async () => {
    const conversation = await setup();
    const message = user("Try again");
    reject = true;
    try {
      assert.equal((await submit(conversation, "retry", 0, message)).status, 502);
    } finally {
      reject = false;
    }
    assert.equal(await revision(conversation.id), "0");
    assert.deepEqual(await history(conversation.id), []);
    const { rows: [row] } = await db.query("SELECT state,lease_expires_at,result FROM conversation_turns WHERE conversation_id=$1",
      [conversation.id]);
    assert.deepEqual(row, { state: "failed", lease_expires_at: null, result: null });
    assert.equal((await submit(conversation, "retry", 0, user("Different"))).status, 409);
    assert.equal((await submit(conversation, "retry", 0, message)).status, 200);
    assert.equal(await revision(conversation.id), "1");
  });

  await t.test("expired claims can be recovered and stale inference cannot commit", async () => {
    const conversation = await setup();
    const message = user("Recover this turn");
    const ready = pauseUpstream();
    const old = submit(conversation, "recover", 0, message);
    const resumeOld = await ready;
    await db.query("UPDATE conversation_turns SET lease_expires_at=now()-interval '1 second' WHERE conversation_id=$1",
      [conversation.id]);
    const replacementReady = pauseUpstream();
    const replacement = submit(conversation, "recover", 0, message);
    const resumeReplacement = await replacementReady;
    try {
      resumeOld();
      assert.equal((await old).status, 409);
      assert.equal(await revision(conversation.id), "0");
      assert.deepEqual(await history(conversation.id), []);
    } finally {
      resumeReplacement();
    }
    const recovered = await replacement;
    assert.equal(recovered.status, 200);
    assert.equal((await recovered.json()).revision, 1);
    assert.deepEqual(await history(conversation.id), [message, assistant("Ada")]);
    assert.equal(await revision(conversation.id), "1");
  });

  await t.test("rejects unauthorized, unsupported, and oversized turns without inference", async () => {
    const conversation = await setup();
    const foreign = await setup();
    const count = stub.requests.length;
    assert.equal((await submit(conversation, "foreign", 0, user("Hi"), {}, foreign.key)).status, 404);
    assert.equal((await submit(conversation, null, 0, user("Hi"))).status, 400);
    assert.equal((await submit(conversation, "streamed", 0, user("Hi"), { stream: true })).status, 400);
    await db.query("INSERT INTO conversation_messages(conversation_id,position,message) VALUES ($1,0,$2)",
      [conversation.id, user("x".repeat(65536))]);
    assert.equal((await submit(conversation, "long", 0, user("Hi"))).status, 400);
    assert.equal(await revision(conversation.id), "0");
    assert.equal(stub.requests.length, count);
  });
});
