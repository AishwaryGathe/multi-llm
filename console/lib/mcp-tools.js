import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import { Readable } from "node:stream";
import { decryptProviderKey, encryptProviderKey } from "./provider-credentials.js";
import { sseData } from "./sse.js";
import { normalizeResponseFormat } from "./structured-output.js";

const protocolVersion = "2025-06-18";
const slugPattern = /^[a-z][a-z0-9-]{0,23}$/;
const publicTool = /^mcp_([a-z][a-z0-9-]{0,23})__([a-z][a-z0-9-]{0,23})$/;
const denied = new BlockList();
for (const [network, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
]) denied.addSubnet(network, bits);

const configuredHosts = () => new Set((process.env.MCP_ALLOWED_HOSTS ?? "").split(",").map((host) => host.trim().toLowerCase()));
const object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
export const isMcpToolName = (name) => typeof name === "string" && publicTool.test(name);

function endpointFor(value, hosts) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash ||
      url.port || isIP(url.hostname) || url.hostname.includes("[") || !url.hostname.includes(".") ||
      !hosts.has(url.hostname))
    throw new Error("MCP endpoint is not an allowlisted HTTPS destination");
  return url;
}

function abortable(promise, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

async function pinnedAddress(url, resolve, signal) {
  const addresses = await abortable(resolve(url.hostname, { all: true, family: 4 }), signal);
  if (!addresses.length || addresses.some(({ address }) => isIP(address) !== 4 || denied.check(address)))
    throw new Error("MCP endpoint DNS resolved to a disallowed address");
  return addresses[0].address;
}

function postHttps({ url, address, headers, body, signal }) {
  return new Promise((resolve, reject) => {
    const pending = request(url, {
      method: "POST", headers, signal, agent: false, family: 4, autoSelectFamily: false, rejectUnauthorized: true,
      lookup: (_host, _opts, callback) => callback(null, address, 4),
    }, (response) => {
      try {
        const noBody = [204, 205, 304].includes(response.statusCode);
        if (noBody) response.resume();
        resolve(new Response(noBody ? null : Readable.toWeb(response), {
          status: response.statusCode, headers: response.headers,
        }));
      } catch (error) {
        response.destroy();
        reject(error);
      }
    });
    pending.once("error", reject);
    pending.end(body);
  });
}

export async function saveMcpConnection(db, workspaceId, config, token) {
  if (!object(config) || typeof config.slug !== "string" || !slugPattern.test(config.slug) ||
      typeof token !== "string" || !/^[!-~]{1,4096}$/.test(token))
    throw new Error("Invalid MCP connection or bearer token");
  const endpoint = endpointFor(config.endpoint, configuredHosts());
  const approved = config.tools;
  if (!object(approved) || !Object.keys(approved).length || Object.keys(approved).length > 16)
    throw new Error("Configure 1 to 16 approved tools");
  for (const [alias, rule] of Object.entries(approved)) {
    if (!slugPattern.test(alias) || !object(rule) || rule.read_only !== true ||
        typeof rule.remote_name !== "string" || !/^[A-Za-z0-9_.-]{1,128}$/.test(rule.remote_name) ||
        typeof rule.description !== "string" || Buffer.byteLength(rule.description) > 512 ||
        rule.parameters?.additionalProperties !== false)
      throw new Error("Invalid approved read-only tool");
    normalizeResponseFormat({ type: "json_schema", json_schema: { name: alias, schema: rule.parameters } });
  }
  await db.query(
    `INSERT INTO mcp_connections(workspace_id,slug,endpoint,encrypted_token,tool_allowlist)
     VALUES($1,$2,$3,$4,$5)
     ON CONFLICT(workspace_id,slug) DO UPDATE SET endpoint=EXCLUDED.endpoint,
       encrypted_token=EXCLUDED.encrypted_token,tool_allowlist=EXCLUDED.tool_allowlist`,
    [workspaceId, config.slug, endpoint.href, encryptProviderKey("mcp:" + config.slug, token, workspaceId), approved],
  );
}

export async function loadMcpTool(db, workspaceId, name) {
  const match = typeof name === "string" && publicTool.exec(name);
  if (!match) return;
  const [, slug, alias] = match;
  const { rows: [connection] } = await db.query(
    "SELECT endpoint,encrypted_token,tool_allowlist FROM mcp_connections WHERE workspace_id=$1 AND slug=$2",
    [workspaceId, slug],
  );
  const approved = connection?.tool_allowlist;
  const rule = approved && Object.hasOwn(approved, alias) ? approved[alias] : undefined;
  if (rule?.read_only !== true || rule.parameters?.additionalProperties !== false) return;
  return { name, slug, workspaceId, endpoint: connection.endpoint, token: connection.encrypted_token, rule };
}

function boundedBody(response) {
  if (!response.body) throw new Error("MCP server returned no response body");
  let bytes = 0;
  return response.body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > 65536) throw new Error("MCP response exceeded 64 KiB");
      controller.enqueue(chunk);
    },
  }));
}

export async function invokeMcpTool(tool, encodedArguments, signal, options = {}) {
  const { resolve = lookup, post = postHttps, hosts = configuredHosts() } = options;
  if (!tool || tool.rule.read_only !== true) throw new Error("MCP tool is not approved");
  const url = endpointFor(tool.endpoint, hosts);
  if (Buffer.byteLength(encodedArguments) > 4096) throw new Error("MCP arguments are too large");
  const args = JSON.parse(encodedArguments);
  const schema = normalizeResponseFormat({
    type: "json_schema", json_schema: { name: tool.name, schema: tool.rule.parameters },
  });
  if (!schema.validate(args)) throw new Error("MCP arguments do not match the approved schema");
  signal.throwIfAborted();
  const address = await pinnedAddress(url, resolve, signal);
  const token = decryptProviderKey("mcp:" + tool.slug, tool.token, tool.workspaceId);
  let id = 0;
  let session;
  async function rpc(method, params, { notification = false } = {}) {
    signal.throwIfAborted();
    const requestId = notification ? undefined : ++id;
    const body = JSON.stringify({ jsonrpc: "2.0", id: requestId, method, params });
    const response = await post({ url, address, signal, body, headers: {
      Authorization: "Bearer " + token, "Content-Type": "application/json",
      Accept: "application/json, text/event-stream", "Content-Length": Buffer.byteLength(body),
      ...(id > 1 || notification ? { "MCP-Protocol-Version": protocolVersion } : {}),
      ...(session ? { "Mcp-Session-Id": session } : {}),
    } });
    if (!response.ok || (notification && response.status !== 202)) {
      await response.body?.cancel().catch(() => {});
      throw new Error("MCP server rejected the request");
    }
    if (notification) {
      await response.body?.cancel().catch(() => {});
      return;
    }
    if (method === "initialize") {
      session = response.headers.get("mcp-session-id");
      if (session && !/^[!-~]{1,256}$/.test(session)) {
        await response.body?.cancel().catch(() => {});
        throw new Error("Invalid MCP session identifier");
      }
    }
    const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    let message;
    if (type === "application/json") {
      message = await new Response(boundedBody(response)).json();
    } else if (type === "text/event-stream") {
      for await (const data of sseData(boundedBody(response))) {
        const event = JSON.parse(data);
        if (event?.id === requestId) { message = event; break; }
      }
    } else {
      await response.body?.cancel().catch(() => {});
    }
    if (message?.jsonrpc !== "2.0" || message.id !== requestId || message.error || !object(message.result))
      throw new Error("Invalid MCP response");
    return message.result;
  }

  const init = await rpc("initialize", { protocolVersion, capabilities: {},
    clientInfo: { name: "Multi-LLM", version: "1" } });
  if (init.protocolVersion !== protocolVersion || !object(init.capabilities?.tools))
    throw new Error("MCP server lacks the required protocol or tool capability");
  await rpc("notifications/initialized", undefined, { notification: true });
  let cursor;
  let discovered;
  const seen = new Set();
  for (let page = 0; page < 4; page++) {
    const list = await rpc("tools/list", cursor ? { cursor } : {});
    if (!Array.isArray(list.tools) || list.tools.length > 128) throw new Error("Invalid MCP tool list");
    for (const remote of list.tools) {
      if (remote?.name !== tool.rule.remote_name) continue;
      if (discovered || remote.annotations?.readOnlyHint === false || remote.annotations?.destructiveHint === true)
        throw new Error("MCP discovery conflicts with the approved tool");
      discovered = remote;
    }
    cursor = list.nextCursor;
    if (cursor === undefined) break;
    if (typeof cursor !== "string" || !cursor || cursor.length > 512 || seen.has(cursor))
      throw new Error("Invalid MCP discovery cursor");
    seen.add(cursor);
  }
  if (!discovered || cursor !== undefined) throw new Error("Approved MCP tool was not found");
  let result;
  try {
    result = await rpc("tools/call", { name: tool.rule.remote_name, arguments: args });
  } catch (cause) {
    throw Object.assign(new Error("MCP tool outcome is unknown", { cause }), { code: "ambiguous_tool_execution" });
  }
  if (result.isError || !Array.isArray(result.content) || !result.content.length ||
      !result.content.every((part) => part?.type === "text" && typeof part.text === "string"))
    throw new Error("MCP tool did not return a successful text result");
  const text = result.content.map((part) => part.text).join("\n");
  if (Buffer.byteLength(text) > 4096) throw new Error("MCP tool result is too large");
  return text;
}
