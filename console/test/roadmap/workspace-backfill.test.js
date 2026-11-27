import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { encryptProviderKey } from "../../lib/provider-credentials.js";
import { applyMigrations, disposableDatabase, importRoute, stubProvider } from "./fixtures.js";

const defaultId = "00000000-0000-4000-8000-000000000001";
const provider = "groq";
const model = "openai/gpt-oss-20b";

async function assertOwnership(db) {
  const { rows: workspaces } = await db.query("SELECT id,name FROM workspaces");
  assert.deepEqual(workspaces, [{ id: defaultId, name: "Default workspace" }]);
  const { rows: memberships } = await db.query("SELECT workspace_id,principal_id,role FROM workspace_memberships");
  assert.deepEqual(memberships, [{ workspace_id: defaultId, principal_id: "admin", role: "owner" }]);
  for (const table of ["projects", "inference_settings", "provider_credentials"]) {
    const { rows } = await db.query("SELECT DISTINCT workspace_id FROM " + table);
    assert.deepEqual(rows, [{ workspace_id: defaultId }]);
  }
}

async function project(db, name) {
  const { rows: [row] } = await db.query("INSERT INTO projects(name,routing_models) VALUES($1,$2) RETURNING *",
    [name, JSON.stringify([{ provider, model }])]);
  return row;
}

test("clean install assigns legacy writes to the default workspace and enforces ownership", {
  timeout: 180_000,
}, async (t) => {
  const { db } = await disposableDatabase(t);
  await project(db, "new project");
  await db.query("INSERT INTO provider_credentials(provider,encrypted_key) VALUES($1,$2)", [provider, "fixture"]);
  await assertOwnership(db);
  for (const table of ["projects", "inference_settings", "provider_credentials"]) {
    await assert.rejects(db.query("UPDATE " + table + " SET workspace_id=$1", [randomUUID()]), { code: "23503" });
    await assert.rejects(db.query("UPDATE " + table + " SET workspace_id=NULL"), { code: "23502" });
  }
  await assert.rejects(db.query(
    "INSERT INTO workspace_memberships(workspace_id,principal_id,role) VALUES($1,'admin','member')", [defaultId],
  ), { code: "23505" });
  await assert.rejects(db.query(
    "INSERT INTO workspace_memberships(workspace_id,principal_id,role) VALUES($1,'other','invalid')", [defaultId],
  ), { code: "23514" });
});

test("upgrade preserves existing identities and serves existing product keys", { timeout: 180_000 }, async (t) => {
  const { db, url, closeWithDatabase } = await disposableDatabase(t, { through: 18 });
  process.env.DATABASE_URL = url;
  process.env.PROVIDER_CREDENTIALS_KEY = randomBytes(32).toString("hex");

  const product = await project(db, "existing project");
  await project(db, "second existing project");
  await db.query("UPDATE inference_settings SET preferred='groq', fallback=false, nvidia_cursor=12");
  const { rows: [settings] } = await db.query("SELECT * FROM inference_settings");
  const token = "fixture-existing-key";
  const { rows: [key] } = await db.query(
    "INSERT INTO api_keys(project_id,prefix,digest,expires_at) VALUES($1,'fixture',$2,now()+interval '1 day') RETURNING *",
    [product.id, createHash("sha256").update(token).digest("hex")],
  );
  const secrets = [
    ["groq", "existing-provider-secret", null],
    ["cloudflare", "existing-cloudflare-secret", "0".repeat(32)],
  ];
  const credentials = [];
  for (const [id, secret, account] of secrets) {
    const { rows: [credential] } = await db.query(
      "INSERT INTO provider_credentials(provider,encrypted_key,account_id,verified_at) VALUES($1,$2,$3,now()) RETURNING *",
      [id, encryptProviderKey(id, secret), account],
    );
    credentials.push(credential);
  }

  await db.query(await readFile(new URL("../../db/19-workspaces.sql", import.meta.url), "utf8"));
  await assertOwnership(db);
  const { rows: [updatedProduct] } = await db.query("SELECT * FROM projects WHERE id=$1", [product.id]);
  assert.deepEqual(updatedProduct, { ...product, workspace_id: defaultId });
  const { rows: [updatedSettings] } = await db.query("SELECT * FROM inference_settings");
  assert.deepEqual(updatedSettings, { ...settings, workspace_id: defaultId });
  const { rows: [updatedKey] } = await db.query("SELECT * FROM api_keys WHERE id=$1", [key.id]);
  assert.deepEqual(updatedKey, key);
  for (const credential of credentials) {
    const { rows: [updated] } = await db.query("SELECT * FROM provider_credentials WHERE provider=$1",
      [credential.provider]);
    assert.deepEqual(updated, { ...credential, workspace_id: defaultId });
  }

  await applyMigrations(db, { after: 19 });
  const stub = await stubProvider(t, (_body, response) => {
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      choices: [{ message: { content: "Existing credential works." }, finish_reason: "stop" }],
    }));
  });
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input, init) => {
    assert.equal(input, stub.url);
    return fetch(input, init);
  });
  const { providers } = await import("../../lib/provider-config.js");
  providers.groq.url = stub.url;
  const { pool } = await import("../../lib/db.js");
  closeWithDatabase(pool);
  const { POST } = await importRoute("v1/chat/completions/route.js");
  const response = await POST(new Request("http://localhost/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ messages: [{ role: "user", content: "Continue." }] }),
  }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).model, model);
  assert.equal(stub.requests[0].authorization, "Bearer existing-provider-secret");
  const { rows: [call] } = await db.query("SELECT project_id,key_id,status FROM calls WHERE id=$1",
    [response.headers.get("x-request-id")]);
  assert.deepEqual(call, { project_id: product.id, key_id: key.id, status: 200 });
});
