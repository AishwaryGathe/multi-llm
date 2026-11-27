import { APIError, envelopeError, transportError } from "./transport.js";
import type { ChatCompletionChunk } from "./types.js";

const frameLimit = 512 * 1024;

export async function* completionStream(response: Response, signal: AbortSignal): AsyncGenerator<ChatCompletionChunk> {
  const requestId = response.headers.get("x-request-id");
  const protocolError = (message: string, code = "invalid_stream", cause?: unknown) =>
    new APIError(message, { status: response.status, requestId, code, cause });
  if (!response.body || !response.headers.get("content-type")?.toLowerCase().startsWith("text/event-stream")) {
    void response.body?.cancel().catch(() => {});
    throw protocolError("Expected a chat completion event stream");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const abort = () => { void reader.cancel(signal.reason).catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  let lineRemainder = "";
  let data: string[] = [];
  let frameSize = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      let input: string;
      try {
        input = lineRemainder + decoder.decode(value, { stream: !done });
      } catch (cause) {
        throw protocolError("Invalid UTF-8 in completion stream", "invalid_stream", cause);
      }
      const lines = /\r\n|[\r\n]/g;
      let start = 0;
      for (const newline of input.matchAll(lines)) {
        const end = newline.index;
        if (!done && newline[0] === "\r" && end === input.length - 1) break;
        const line = input.slice(start, end);
        start = end + newline[0].length;
        frameSize += line.length + 1;
        if (frameSize > frameLimit) throw protocolError("Completion stream frame is too large");
        if (line.startsWith("data:") || line === "data") {
          data.push(line.slice(5).replace(/^ /, ""));
        } else if (!line) {
          const event = data.join("\n");
          data = [];
          frameSize = 0;
          if (!event) continue;
          if (event === "[DONE]") return;
          let payload: unknown;
          try { payload = JSON.parse(event); }
          catch (cause) { throw protocolError("Invalid completion stream event", "invalid_stream", cause); }
          if (payload && typeof payload === "object" && "error" in payload)
            throw envelopeError(payload, response, "Completion stream failed");
          if (!payload || typeof payload !== "object" || !("object" in payload) ||
              payload.object !== "chat.completion.chunk" || !("choices" in payload) || !Array.isArray(payload.choices))
            throw protocolError("Invalid chat completion chunk");
          yield payload as ChatCompletionChunk;
          signal.throwIfAborted();
        }
      }
      lineRemainder = input.slice(start);
      if (frameSize + lineRemainder.length > frameLimit) throw protocolError("Completion stream frame is too large");
      if (done) throw protocolError("Completion stream closed before [DONE]", "incomplete_stream");
    }
  } catch (cause) {
    if (cause instanceof APIError && !signal.aborted) throw cause;
    throw transportError(cause, signal, requestId);
  } finally {
    signal.removeEventListener("abort", abort);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
