import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import {
  decryptProviderKey, encryptProviderKey, markProviderVerified, readProviderCredential, saveProviderCredential,
} from "../../lib/provider-credentials.js";
import { builtInPrincipalId, defaultWorkspaceId, removeWorkspaceMember, workspaceRole } from "../../lib/workspaces.js";
import { applyMigrations, disposableDatabase, importRoute, stubProvider } from "./fixtures.js";

const model = "openai/gpt-oss-20b";
const otherModel = "openai/gpt-oss-120b";

test("workspace memberships, provider credentials, models and product inference are scoped", {
  timeout: 180_000,
}, async (t) => {
  const { db, url, closeWithDatabase } = await disposableDatabase(t, { through: 19 });
  process.env.DATABASE_URL = url;
  process.env.ADMIN_PASSWORD = "workspace-fixture-password";
  process.env.PROVIDER_CREDENTIALS_KEY = randomBytes(32).toString("hex");
  const oldEnvelope = encryptProviderKey("groq", "default-key");
  await db.query(
    "INSERT INTO provider_credentials(provider,encrypted_key) VALUES ('groq',$1)", [oldEnvelope],
  );
  const { pool } = await import("../../lib/db.js");
  closeWithDatabase(pool);
  const { createAdminSession, isAdmin, sessionCookie } = await import("../../lib/admin.js");
  const { createKey, replaceKey, authenticateKey } = await import("../../lib/api-keys.js");
  const { createConversation } = await import("../../lib/conversations.js");
  const oldToken = randomBytes(32).toString("base64url");
  const oldDigest = createHmac("sha256", process.env.ADMIN_PASSWORD).update("multi-llm-session:" + oldToken).digest("hex");
  await db.query("INSERT INTO console_sessions(digest,expires_at) VALUES ($1,now()+interval '1 hour')", [oldDigest]);
  await applyMigrations(db, { after: 19 });

  const other = randomUUID();
  await db.query("INSERT INTO workspaces(id,name) VALUES ($1,'Other workspace')", [other]);
  await db.query(
    "INSERT INTO workspace_memberships(workspace_id,principal_id,role) VALUES ($1,'other-owner','owner')", [other],
  );
  await db.query("UPDATE inference_settings SET preferred='inception',fallback=false WHERE workspace_id=$1",
    [defaultWorkspaceId]);
  await db.query("INSERT INTO inference_settings(workspace_id,preferred,fallback) VALUES ($1,'groq',false)", [other]);
  await saveProviderCredential(db, other, "groq", { key: "other-key" });
  await saveProviderCredential(db, other, "nvidia", { key: "other-nvidia-key" });

  const stub = await stubProvider(t, (_body, response) => {
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      choices: [{ message: { content: "OK" }, finish_reason: "stop" }],
    }));
  });
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (input, init) => {
    assert.equal(input, stub.url);
    return fetch(input, init);
  });
  const { providers } = await import("../../lib/provider-config.js");
  providers.groq.url = stub.url;
  const { POST: chat } = await importRoute("v1/chat/completions/route.js");
  const { GET: list } = await importRoute("v1/models/route.js");
  const { GET: retrieve } = await importRoute("v1/models/[...id]/route.js");
  const { GET: conversation, DELETE: removeConversation } = await importRoute("v1/multi-llm/conversations/[id]/route.js");
  const { POST: credentials } = await importRoute("providers/credentials/route.js");

  async function createProduct(workspaceId, model) {
    const { rows: [row] } = await db.query(
      "INSERT INTO projects(workspace_id,name,routing_models) VALUES ($1,'Fixture',$2) RETURNING id",
      [workspaceId, model ? JSON.stringify([{ provider: "groq", model }]) : null],
    );
    return { id: row.id, key: await createKey(db, row.id, 1, workspaceId) };
  }

  const current = await createProduct(defaultWorkspaceId, model);
  const remote = await createProduct(other, otherModel);
  const inheritedCurrent = await createProduct(defaultWorkspaceId);
  const inheritedRemote = await createProduct(other);

  function request(path, key, method = "GET", body) {
    return new Request("http://localhost/" + path, {
      method,
      headers: { Authorization: "Bearer " + key, ...(body && { "Content-Type": "application/json" }) },
      ...(body && { body: JSON.stringify(body) }),
    });
  }

  await t.test("binds legacy sessions to membership and blocks cross-workspace owner changes", async () => {
    assert.equal(await isAdmin(oldToken), true);
    assert.equal(await isAdmin(oldToken, other), false);
    const newToken = await createAdminSession();
    assert.equal(await isAdmin(newToken), true);
    await db.query(
      "INSERT INTO workspace_memberships(workspace_id,principal_id,role) VALUES ($1,$2,'member')",
      [other, builtInPrincipalId],
    );
    assert.equal(await isAdmin(newToken, other), false);
    assert.equal(await removeWorkspaceMember(db, other, builtInPrincipalId, "other-owner"), false);
    assert.equal(await removeWorkspaceMember(db, defaultWorkspaceId, "other-owner", builtInPrincipalId), false);
    await assert.rejects(removeWorkspaceMember(db, other, "other-owner", "other-owner"), { code: "23514" });
    await assert.rejects(db.query(
      "UPDATE workspace_memberships SET role='admin' WHERE workspace_id=$1 AND principal_id='other-owner'", [other],
    ), { code: "23514" });
    await db.query(
      "INSERT INTO workspace_memberships(workspace_id,principal_id,role) VALUES ($1,'second-owner','owner')", [other],
    );
    const raced = await Promise.allSettled(["other-owner", "second-owner"].map((actor) =>
      removeWorkspaceMember(pool, other, actor, actor)));
    assert.equal(raced.filter((result) => result.status === "fulfilled" && result.value).length, 1);
    const { rows: [owner] } = await db.query(
      "SELECT principal_id FROM workspace_memberships WHERE workspace_id=$1 AND role='owner'", [other],
    );
    assert.equal(await workspaceRole(db, other, owner.principal_id), "owner");
  });

  await t.test("credential writes and verification are scoped and legacy keys remain readable", async () => {
    const original = await readProviderCredential(db, defaultWorkspaceId, "groq");
    const isolated = await readProviderCredential(db, other, "groq");
    assert.equal(original.encrypted_key, oldEnvelope);
    assert.equal(decryptProviderKey("groq", original.encrypted_key), "default-key");
    assert.equal(decryptProviderKey("groq", isolated.encrypted_key, other), "other-key");
    assert.throws(() => decryptProviderKey("groq", isolated.encrypted_key, defaultWorkspaceId));
    assert.equal(await markProviderVerified(db, other, "groq", original.encrypted_key), false);

    function consoleRequest(body) {
      const incoming = request("providers/credentials", "unused", "POST", body);
      Object.defineProperty(incoming, "cookies", { value: {
        get: (name) => name === sessionCookie ? { value: oldToken } : undefined,
      } });
      return incoming;
    }
    const missing = await credentials(consoleRequest({ operation: "test", provider: "nvidia" }));
    assert.equal(missing.status, 404);
    const saved = await credentials(consoleRequest({ operation: "save", provider: "groq", key: "new-default-key" }));
    assert.equal(saved.status, 200);
    assert.equal(stub.requests.at(-1).authorization, "Bearer new-default-key");
    assert.deepEqual(await readProviderCredential(db, other, "groq"), isolated);
  });

  await t.test("keys and model policies cannot authorize a different workspace", async () => {
    const row = await authenticateKey(db, remote.key);
    assert.equal(row.workspace_id, other);
    assert.equal(await authenticateKey(db, remote.key, defaultWorkspaceId), undefined);
    await assert.rejects(createKey(db, remote.id, 1, defaultWorkspaceId), /Project not found/);
    await assert.rejects(replaceKey(db, remote.id, row.id, 1, defaultWorkspaceId), /eligible for rotation/);

    const rotated = await replaceKey(db, remote.id, row.id, 1, other);
    assert.equal((await authenticateKey(db, rotated)).workspace_id, other);

    const inspect = (key) => list(request("v1/models", key)).then((response) => response.json());
    assert.deepEqual((await inspect(inheritedCurrent.key)).data.map(({ id }) => id), ["inception:mercury-3"]);
    assert.ok((await inspect(inheritedRemote.key)).data.every(({ id }) => id.startsWith("groq:")));
    const foreign = await retrieve(request("v1/models/other", current.key),
      { params: Promise.resolve({ id: ["groq:openai", "gpt-oss-120b"] }) });
    assert.equal(foreign.status, 404);
    const stored = await createConversation(db, remote.id);
    const context = { params: Promise.resolve({ id: stored.id }) };
    assert.equal((await conversation(request("v1/multi-llm/conversations/" + stored.id, current.key), context)).status, 404);
    assert.equal((await removeConversation(request("v1/multi-llm/conversations/" + stored.id, current.key, "DELETE"), context)).status, 404);
    assert.equal((await conversation(request("v1/multi-llm/conversations/" + stored.id, remote.key), context)).status, 200);
  });

  await t.test("inference uses workspace credential and audit ownership", async () => {
    const complete = (key, requestedModel) => chat(request("v1/chat/completions", key, "POST", {
      model: requestedModel, messages: [{ role: "user", content: "Hello" }],
    }));
    const first = await complete(current.key, "groq:" + model);
    assert.equal(first.status, 200);
    assert.equal(stub.requests.at(-1).authorization, "Bearer new-default-key");
    await db.query(
      "INSERT INTO provider_cooldowns(workspace_id,provider,model,until_at) VALUES ($1,'groq','*',now()+interval '5 minutes')",
      [defaultWorkspaceId],
    );
    assert.equal((await complete(current.key)).status, 503);
    const second = await complete(remote.key, "groq:" + otherModel);
    assert.equal(second.status, 200);
    assert.equal(stub.requests.at(-1).authorization, "Bearer other-key");
    const { rows: [audit] } = await db.query("SELECT workspace_id,project_id FROM calls WHERE id=$1",
      [second.headers.get("x-request-id")]);
    assert.deepEqual(audit, { workspace_id: other, project_id: remote.id });
  });
});
