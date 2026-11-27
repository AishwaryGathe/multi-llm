import { spaceId } from "./provider-config.js";
import { quotaError } from "./quota.js";
const metered = process.env.SPACE_METERED === "true";
const spaceUrl = "https://" + spaceId.replace("/", "-") + ".hf.space/gradio_api/call/";

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export async function readJson(req, maxBytes = 65536, { allowEmpty = false, onSize } = {}) {
  const isJson = req.headers.get("content-type")?.split(";")[0].trim() === "application/json";
  if (!allowEmpty && !isJson) fail(415, "Expected application/json");
  const chunks = [];
  let size = 0;
  for await (const chunk of req.body || []) {
    size += chunk.length;
    if (size && !isJson) fail(415, "Expected application/json");
    if (size > maxBytes) fail(413, "Request body is too large");
    chunks.push(chunk);
  }
  if (allowEmpty && size === 0) return {};
  let input;
  try {
    input = JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    fail(400, "Invalid JSON");
  }
  if (!input || typeof input !== "object" || Array.isArray(input))
    fail(400, "Expected an object");
  onSize?.(size);
  return input;
}

// Iterating the fetch body directly keeps cancellation and read failures
// inside the request promise, including when a complete event arrives early.
async function* eventLines(body) {
  let partial = "";
  let previousCR = false;
  for await (let chunk of body.pipeThrough(new TextDecoderStream())) {
    if (!chunk) continue;
    if (previousCR && chunk.startsWith("\n")) chunk = chunk.slice(1);
    previousCR = chunk.endsWith("\r");
    const lines = (partial + chunk).split(/\r\n|\r|\n/);
    partial = lines.pop();
    yield* lines;
  }
  if (partial) yield partial;
}

export async function generate(data, signal, onDelta, credential) {
  const streaming = Boolean(onDelta && process.env.SPACE_STREAMING === "true");
  const upstream = spaceUrl + (streaming ? "generate_stream" : metered ? "generate_metered" : "generate");
  const measured = streaming || metered;
  const headers = { Authorization: "Bearer " + credential };
  async function call(url, options) {
    const result = await fetch(url, {
      ...options,
      headers: { ...headers, ...options.headers },
      signal,
      redirect: "error",
    });
    if (result.status === 429)
      throw Object.assign(
        quotaError("Space quota or capacity limit reached", result.headers.get("retry-after")),
        { rateLimited: true },
      );
    if (!result.ok) fail(502, "Space request failed");
    return result;
  }
  const submission = await call(upstream, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ data }),
  });
  const { event_id } = await submission.json();
  if (typeof event_id !== "string" || !/^[a-zA-Z0-9_-]+$/.test(event_id))
    fail(502, "Invalid Space event ID");
  const result = await call(upstream + "/" + event_id, {});
  let event = "",
    payload = [],
    streamed = "";
  for await (const line of eventLines(result.body)) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) payload.push(line.slice(5).trimStart());
    else if (!line) {
      if (event === "error") {
        if (/quota|rate limit/i.test(payload.join(" ")))
          throw quotaError("Space quota or capacity limit reached");
        fail(502, "Space generation failed");
      }
      if (event === "complete" || (streaming && event === "generating")) {
        const output = JSON.parse(payload.join("\n"));
        if (!Array.isArray(output) || typeof output[0] !== "string")
          fail(502, "Invalid Space output");
        if (streaming && !output[0].startsWith(streamed))
          fail(502, "Space stream returned inconsistent text");
        if (streaming && output[0].length > streamed.length) {
          await onDelta(output[0].slice(streamed.length));
          streamed = output[0];
        }
        if (event === "complete") {
          if (
            measured &&
            (!Number.isSafeInteger(output[1]) ||
              output[1] < 0 ||
              !Number.isSafeInteger(output[2]) ||
              output[2] < 0)
          )
            fail(502, "Invalid Space token counts");
          return {
            content: output[0],
            input: measured ? output[1] : Math.ceil(Array.from(data[0]).length / 4),
            output: measured ? output[2] : Math.ceil(Array.from(output[0]).length / 4),
            estimated: !measured,
          };
        }
      }
      event = "";
      payload = [];
    }
  }
  fail(502, "Space closed before completing the request");
}
