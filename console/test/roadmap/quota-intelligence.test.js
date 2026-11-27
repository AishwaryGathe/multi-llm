import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { Pool } from "pg";
import { observeGroqQuota, quotaScope, reserveProviderQuota, settleProviderQuota } from "../../lib/provider-quota.js";
import { disposableDatabase, importRoute, stubProvider } from "./fixtures.js";

const quotaHeaders = {
  "x-ratelimit-limit-requests": "4",
  "x-ratelimit-remaining-requests": "1",
  "x-ratelimit-reset-requests": "2m59.56s",
  "x-ratelimit-limit-tokens": "2000",
  "x-ratelimit-remaining-tokens": "1000",
  "x-ratelimit-reset-tokens": "45s",
};

test("parses Groq quota observations without guessing missing limits", () => {
  const now = Date.now();
  const observations = observeGroqQuota(new Headers(quotaHeaders), now);
  assert.deepEqual(observations.map(({ dimension, remaining, resetAt }) => [dimension, remaining, +resetAt - now]),
    [["requests", 1, 179560], ["tokens", 1000, 45000]]);
  assert.deepEqual(observeGroqQuota(new Headers({ "x-ratelimit-remaining-requests": "0" }), now), []);
  assert.deepEqual(observeGroqQuota(new Headers({
    "x-ratelimit-remaining-tokens": "999", "x-ratelimit-limit-tokens": "1", "x-ratelimit-reset-tokens": "45s",
  }), now), []);
  assert.notDeepEqual(quotaScope("groq", "first", "model"), quotaScope("groq", "second", "model"));
  assert.equal(quotaScope("nvidia", "first", "model"), null);
});

test("atomic reservations protect all known dimensions and release expired leases", { timeout: 180_000 }, async (t) => {
  const { db, url, closeWithDatabase } = await disposableDatabase(t, { through: 15 });
  await db.query(await readFile(new URL("../../db/16-provider-quota.sql", import.meta.url), "utf8"));
  const pool = new Pool({ connectionString: url });
  closeWithDatabase(pool);
  const scope = quotaScope("groq", "fixture", "one");
  const [first, second] = await Promise.all([pool.connect(), pool.connect()]);
  try {
    async function snapshot(dimension, remaining) {
      await db.query(
        `INSERT INTO provider_quota_snapshots(provider,credential_id,model,dimension,remaining,observed_at,reset_at)
         VALUES ($1,$2,$3,$4,$5,now(),now()+interval '1 hour')
         ON CONFLICT (provider,credential_id,model,dimension) DO UPDATE SET remaining=EXCLUDED.remaining`,
        [...scope, dimension, remaining],
      );
    }
    for (const [dimension, remaining, cost] of [["requests", 1, 60], ["tokens", 100, 60], ["concurrency", 1, 60]]) {
      await db.query("DELETE FROM provider_quota_snapshots");
      await snapshot(dimension, remaining);
      const claims = await Promise.all([reserveProviderQuota(first, scope, cost), reserveProviderQuota(second, scope, cost)]);
      assert.equal(claims.filter(({ id }) => id).length, 1);
      assert.equal(claims.find(({ reason }) => reason).reason, "provider_quota:" + dimension);
      // Cancel before dispatch and release the reservation without spending quota.
      await settleProviderQuota(first, scope, claims.find(({ id }) => id).id, [], false);
      const another = await reserveProviderQuota(first, scope, cost);
      assert.ok(another.id);
      await settleProviderQuota(first, scope, another.id, [], true);
    }
    const lease = await reserveProviderQuota(first, scope, 60);
    assert.ok(lease.id, "a finished attempt releases concurrency");
    await db.query("UPDATE provider_quota_reservations SET expires_at=now()-interval '1 second'");
    const replacement = await reserveProviderQuota(first, scope, 60);
    assert.ok(replacement.id);
    await settleProviderQuota(second, scope, lease.id, [], true);
    assert.equal((await reserveProviderQuota(first, scope, 60)).reason, "provider_quota:concurrency");
    await settleProviderQuota(first, scope, replacement.id, [], false);

    await db.query("DELETE FROM provider_quota_snapshots");
    await snapshot("tokens", 0);
    assert.equal((await reserveProviderQuota(first, scope, 60)).reason, "provider_quota:tokens");
    await db.query("UPDATE provider_quota_snapshots SET observed_at=now()-interval '2 minutes'");
    const stale = await reserveProviderQuota(first, scope, 60);
    assert.ok(stale.id);
    await settleProviderQuota(first, scope, stale.id, [], false);
    await db.query("UPDATE provider_quota_snapshots SET reset_at=now()-interval '1 second'");
    const reset = await reserveProviderQuota(first, scope, 60);
    assert.ok(reset.id);
    await settleProviderQuota(first, scope, reset.id, observeGroqQuota(new Headers(quotaHeaders)), true);
    const { rows } = await db.query("SELECT dimension,remaining FROM provider_quota_snapshots ORDER BY dimension");
    assert.deepEqual(rows, [{ dimension: "requests", remaining: "1" }, { dimension: "tokens", remaining: "1000" }]);
  } finally {
    first.release();
    second.release();
  }
});

test("routes around known exhaustion and reconciles cancellation", { timeout: 180_000 }, async (t) => {
  const { db, url, closeWithDatabase } = await disposableDatabase(t);
  const model = "openai/gpt-oss-20b";
  const fallback = "openai/gpt-oss-120b";
  let startHeld;
  const held = new Promise((resolve) => { startHeld = resolve; });
  const upstream = await stubProvider(t, (body, res) => {
    if (body.model === model && body.messages[0].content === "hold") {
      startHeld();
      return;
    }
    const headers = body.model === model ? quotaHeaders : {};
    res.writeHead(200, { "Content-Type": "application/json", ...headers }).end(JSON.stringify({
      choices: [{ message: { content: "Hello" }, finish_reason: "stop" }],
    }));
  });
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input, init) => {
    assert.equal(input, upstream.url);
    return fetch(input, init);
  });
  process.env.DATABASE_URL = url;
  process.env.PROVIDER_CREDENTIALS_KEY = randomBytes(32).toString("hex");
  const { providers } = await import("../../lib/provider-config.js");
  providers.groq.url = upstream.url;
  const { pool } = await import("../../lib/db.js");
  closeWithDatabase(pool);
  const { createKey } = await import("../../lib/api-keys.js");
  const { encryptProviderKey } = await import("../../lib/provider-credentials.js");
  const { POST } = await importRoute("v1/chat/completions/route.js");
  await db.query("INSERT INTO provider_credentials(provider,encrypted_key) VALUES ('groq',$1)",
    [encryptProviderKey("groq", "fixture")]);
  const { rows: [project] } = await db.query(
    "INSERT INTO projects(name,routing_models,concurrent_requests,requests_per_minute,prioritize_fast_models) VALUES ('quota',$1,2,20,true) RETURNING id",
    [JSON.stringify([model, fallback].map((model) => ({ provider: "groq", model })))],
  );
  const key = await createKey(db, project.id, 1);
  function request(content, signal, pinnedModel) {
    return POST(new Request("http://localhost/v1/chat/completions", {
      method: "POST", signal,
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({ model: pinnedModel, messages: [{ role: "user", content }] }),
    }));
  }
  const warm = await request("warm", undefined, model);
  assert.equal(warm.status, 200);
  assert.equal((await warm.json()).model, model);
  const abort = new AbortController();
  const pending = request("hold", abort.signal, model);
  try {
    await Promise.race([held, pending.then(() => { throw new Error("Pinned request never held a reservation"); })]);
    const response = await request("fallback");
    assert.equal(response.status, 200);
    assert.equal((await response.json()).model, fallback);
    const { rows: [skip] } = await db.query(
      "SELECT reason FROM call_attempts WHERE call_id=$1 AND attempt_no=1",
      [response.headers.get("x-request-id")],
    );
    assert.equal(skip.reason, "provider_quota:requests");
  } finally {
    abort.abort();
  }
  const canceled = await pending;
  assert.equal(canceled.status, 499);
  assert.equal((await db.query("SELECT 1 FROM provider_quota_reservations")).rowCount, 0);
  const { rows: [snapshot] } = await db.query(
    "SELECT remaining FROM provider_quota_snapshots WHERE model=$1 AND dimension='requests'", [model],
  );
  assert.equal(snapshot.remaining, "0");
});
