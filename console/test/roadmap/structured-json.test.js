import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { disposableDatabase, importRoute, stubProvider } from "./fixtures.js";

const messages = [{ role: "user", content: "Return a JSON object describing the fixture." }];
const model = "openai/gpt-oss-20b";
const schema = {
  type: "object",
  properties: {
    color: { type: "string", enum: ["teal", "blue"] },
    values: { type: "array", items: { anyOf: [{ type: "integer" }, { type: "null" }] } },
  },
  required: ["color", "values"],
  additionalProperties: false,
};
const strictFormat = { type: "json_schema", json_schema: { name: "fixture", strict: true, schema } };
const jsonObject = { type: "json_object" };
const valid = '{"color":"teal","values":[1,null]}';

test("structured JSON routes and validates native complete responses", { timeout: 180_000 }, async (t) => {
  const { db, url, closeWithDatabase } = await disposableDatabase(t);
  let choice = { message: { content: valid }, finish_reason: "stop" };
  const stub = await stubProvider(t, (_body, response) => {
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ choices: [choice] }));
  });
  const fetch = globalThis.fetch;
  const calls = t.mock.method(globalThis, "fetch", (input, init) => {
    assert.equal(input, stub.url);
    return fetch(input, init);
  });
  process.env.DATABASE_URL = url;
  process.env.PROVIDER_CREDENTIALS_KEY = randomBytes(32).toString("hex");
  const { providers } = await import("../../lib/provider-config.js");
  providers.groq.url = providers.inception.url = stub.url;
  const { pool } = await import("../../lib/db.js");
  closeWithDatabase(pool);
  const { createKey } = await import("../../lib/api-keys.js");
  const { encryptProviderKey } = await import("../../lib/provider-credentials.js");
  const { POST } = await importRoute("v1/chat/completions/route.js");
  for (const provider of ["groq", "inception"]) {
    await db.query("INSERT INTO provider_credentials(provider,encrypted_key) VALUES ($1,$2)",
      [provider, encryptProviderKey(provider, "fixture")]);
  }
  const { rows: [project] } = await db.query(
    "INSERT INTO projects(name,routing_models,requests_per_minute) VALUES ('structured',$1,30) RETURNING id",
    [JSON.stringify([{ provider: "inception", model: "mercury-3" }, { provider: "groq", model }])],
  );
  const key = await createKey(db, project.id, 1);

  function request(response_format, overrides = {}) {
    return POST(new Request("http://localhost/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({ messages, response_format, ...overrides }),
    }));
  }

  await t.test("selects a capable deployment and forwards the requested format", async () => {
    const bestEffort = { type: "json_schema", json_schema: {
      name: "best_effort", schema: { type: "object", properties: { color: { type: "string" } } },
    } };
    for (const format of [jsonObject, bestEffort, strictFormat]) {
      const response = await request(format);
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.model, model);
      assert.equal(body.choices[0].message.content, valid);
      const sent = stub.requests.at(-1).body;
      assert.equal(sent.model, model);
      assert.deepEqual(sent.response_format, format);
      assert.equal(sent.stream, false);
    }
  });

  await t.test("rejects invalid format, unsupported schema, and incompatible routing before dispatch", async () => {
    const before = calls.mock.callCount();
    let deep = { type: "string" };
    for (let depth = 0; depth < 10; depth++) deep = { type: "array", items: deep };
    const formatWith = (replacement) => ({
      type: "json_schema", json_schema: { ...strictFormat.json_schema, schema: { ...schema, ...replacement } },
    });
    for (const [format, overrides] of [
      [{ type: "unsupported" }],
      [formatWith({ required: ["color"] })],
      [formatWith({ additionalProperties: true })],
      [formatWith({ properties: { ...schema.properties, color: { $ref: "https://example.test/schema" } } })],
      [formatWith({ properties: { ...schema.properties, values: deep } })],
      [formatWith({ description: "x".repeat(17 * 1024) })],
      [strictFormat, { model: "inception:mercury-3" }],
      [strictFormat, { stream: true }],
      [strictFormat, { tools: [{ type: "function", function: { name: "lookup" } }] }],
      [jsonObject, { messages: [{ role: "user", content: "Say hello." }] }],
    ]) {
      const response = await request(format, overrides);
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error.param, "response_format");
    }
    assert.equal(calls.mock.callCount(), before);
  });

  await t.test("returns explicit errors for invalid JSON, schema violations, refusal and truncation", async () => {
    for (const [format, message, finish_reason, code] of [
      [jsonObject, { content: "not JSON" }, "stop", "invalid_structured_output"],
      [jsonObject, { content: "[]" }, "stop", "invalid_structured_output"],
      [strictFormat, { content: '{"color":"red","values":[]}' }, "stop", "invalid_structured_output"],
      [strictFormat, { content: '{"color":"teal","values":[],"extra":1}' }, "stop", "invalid_structured_output"],
      [strictFormat, { content: valid }, "length", "structured_output_truncated"],
      [strictFormat, { content: null, refusal: "Declined" }, "stop", "structured_output_refused"],
      [strictFormat, { content: null }, "content_filter", "structured_output_refused"],
    ]) {
      choice = { message, finish_reason };
      const response = await request(format);
      assert.equal(response.status, 502);
      assert.equal((await response.json()).error.code, code);
    }
  });

  await t.test("explicit text uses legacy routing and supports streaming", async () => {
    choice = { message: { content: "Clear text" }, finish_reason: "stop" };
    const response = await request({ type: "text" }, { stream: true });
    assert.equal(response.status, 200);
    const events = await response.text();
    assert.match(events, /Clear text/);
    assert.match(events, /data: \[DONE\]/);
    const sent = stub.requests.at(-1).body;
    assert.equal(sent.model, "mercury-3");
    assert.equal(sent.response_format, undefined);
  });
});
