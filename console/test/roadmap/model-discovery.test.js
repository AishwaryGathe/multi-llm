import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { disposableDatabase, importRoute, stubProvider } from "./fixtures.js";

const groq = { provider: "groq", model: "openai/gpt-oss-20b" };
const inception = { provider: "inception", model: "mercury-3" };
const gemma = { provider: "gemma", model: "gemma-4-e2b" };
const groqId = "groq:openai/gpt-oss-20b";
const inceptionId = "inception:mercury-3";
const gemmaId = "gemma:gemma-4-e2b";

test("project-scoped model discovery", { timeout: 180_000 }, async (t) => {
  const { db, url, closeWithDatabase } = await disposableDatabase(t);
  const stub = await stubProvider(t, (_body, response) => {
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      choices: [{ message: { content: "Hello" }, finish_reason: "stop" }],
    }));
  });
  const fetch = globalThis.fetch;
  const upstream = t.mock.method(globalThis, "fetch", (input, init) => {
    assert.equal(input, stub.url);
    return fetch(input, init);
  });

  process.env.DATABASE_URL = url;
  process.env.PROVIDER_CREDENTIALS_KEY = randomBytes(32).toString("hex");
  const { providers } = await import("../../lib/provider-config.js");
  providers.groq.url = stub.url;
  const { pool } = await import("../../lib/db.js");
  closeWithDatabase(pool);
  const { createKey, authenticateKey } = await import("../../lib/api-keys.js");
  const { encryptProviderKey } = await import("../../lib/provider-credentials.js");
  const { GET: list } = await importRoute("v1/models/route.js");
  const { GET: retrieve } = await importRoute("v1/models/[...id]/route.js");
  const { POST: chat } = await importRoute("v1/chat/completions/route.js");

  await db.query("INSERT INTO provider_credentials(provider, encrypted_key) VALUES ($1, $2)",
    [groq.provider, encryptProviderKey(groq.provider, "fixture-provider-key")]);

  async function project(name, routes = null) {
    const { rows: [row] } = await db.query(
      "INSERT INTO projects(name, routing_models) VALUES ($1, $2) RETURNING id",
      [name, routes && JSON.stringify(routes)],
    );
    return createKey(db, row.id, 1);
  }

  const keyA = await project("one", [groq, gemma, groq]);
  const keyB = await project("two", [inception]);
  const keyDefault = await project("workspace default");

  function request(path, key, body) {
    const headers = key ? { Authorization: "Bearer " + key } : {};
    if (body) headers["Content-Type"] = "application/json";
    return new Request("http://localhost/v1/" + path, {
      headers,
      ...(body && { method: "POST", body: JSON.stringify(body) }),
    });
  }

  function lookup(id, key) {
    return retrieve(request("models/" + encodeURIComponent(id), key), { params: Promise.resolve({ id: [id] }) });
  }

  function completion(model, key) {
    return chat(request("chat/completions", key, { model, messages: [{ role: "user", content: "Hello" }] }));
  }

  async function listed(key) {
    const response = await list(request("models", key));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    assert.ok(response.headers.has("x-request-id"));
    const body = await response.json();
    assert.equal(body.object, "list");
    return body.data;
  }

  await t.test("lists stable, deduplicated qualified IDs and retrieves the same object", async () => {
    const models = await listed(keyA);
    assert.deepEqual(models.map(({ multi_llm, ...model }) => model), [
      { id: groqId, object: "model", created: 0, owned_by: groq.provider },
      { id: gemmaId, object: "model", created: 0, owned_by: gemma.provider },
    ]);
    assert.deepEqual((await listed(keyB)).map(({ id }) => id), [inceptionId]);
    const response = await lookup(groqId, keyA);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), models[0]);
    assert.equal(upstream.mock.callCount(), 0);
  });

  await t.test("shares inherited workspace policy and NVIDIA pool without advancing its cursor", async () => {
    const nvidiaModel = "nvidia/nemotron-3.5-bolt-e4b";
    await db.query(
      "UPDATE inference_settings SET preferred='nvidia', fallback=false, nvidia_mode='all', nvidia_cursor=12",
    );
    const models = await listed(keyDefault);
    assert.ok(models.some(({ id }) => id === "nvidia:" + nvidiaModel));
    assert.ok(models.every(({ owned_by }) => owned_by === "nvidia"));
    const { rows: [settings] } = await db.query("SELECT nvidia_cursor FROM inference_settings");
    assert.equal(Number(settings.nvidia_cursor), 12);
    const forbidden = await completion(groqId, keyDefault);
    assert.equal(forbidden.status, 400);
    assert.equal((await forbidden.json()).error.param, "model");
    assert.equal(upstream.mock.callCount(), 0);
  });

  await t.test("enforces bearer auth and hides foreign and unknown model IDs", async () => {
    const revoked = await project("revoked", [groq]);
    const { id } = await authenticateKey(db, revoked);
    await db.query("UPDATE api_keys SET revoked_at=now() WHERE id=$1", [id]);
    for (const token of [undefined, "invalid-key", revoked]) {
      for (const response of [await list(request("models", token)), await lookup(groqId, token)]) {
        assert.equal(response.status, 401);
        assert.equal((await response.json()).error.type, "authentication_error");
        assert.equal(response.headers.get("cache-control"), "private, no-store");
      }
    }
    for (const id of [groqId, "unknown:model", "auto", groq.model]) {
      const response = await lookup(id, keyB);
      assert.equal(response.status, 404);
      assert.deepEqual(await response.json(), {
        error: { message: "Unknown model", type: "invalid_request_error", param: null, code: "model_not_found" },
      });
    }
    assert.equal(upstream.mock.callCount(), 0);
  });

  await t.test("chat accepts discovered IDs for that project and never dispatches foreign IDs", async () => {
    const count = upstream.mock.callCount();
    const unauthorized = await completion(groqId, keyB);
    assert.equal(unauthorized.status, 400);
    assert.equal((await unauthorized.json()).error.param, "model");
    assert.equal(upstream.mock.callCount(), count);
    const response = await completion(groqId, keyA);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).model, groq.model);
    assert.equal(upstream.mock.callCount(), count + 1);
    assert.equal(stub.requests.at(-1).body.model, groq.model);
  });
});
