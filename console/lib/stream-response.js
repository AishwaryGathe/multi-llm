import { randomUUID } from "node:crypto";

function completionError({ status, error, code, param }) {
  const type = status === 401 ? "authentication_error"
    : status === 429 ? "rate_limit_error"
      : status < 500 ? "invalid_request_error" : "server_error";
  return { error: { message: error, type, param: param ?? null, code: code ?? null } };
}

export function completionFinishReason(reason) {
  switch (reason) {
    case "length":
    case "max_tokens":
    case "MAX_TOKENS":
      return "length";
    case "content_filter":
    case "SAFETY":
      return "content_filter";
    case "tool_calls":
    case "function_call":
      return reason;
    default:
      return "stop";
  }
}

function errorResponse(outcome, publicApi = false) {
  const { id, status, error, code, retryAfter, param } = outcome;
  const requestId = id ?? (publicApi ? randomUUID() : undefined);
  const headers = requestId ? { "X-Request-Id": requestId } : {};
  if (status === 429 && (!code || retryAfter))
    headers["Retry-After"] = String(retryAfter ?? 60);
  const body = publicApi ? completionError(outcome) : { error: { message: error, code, param } };
  return Response.json(body, { status, headers });
}

export { errorResponse };

export function completionUsage(result) {
  return {
    prompt_tokens: result.input,
    completion_tokens: result.output,
    total_tokens: result.input + result.output,
    estimated: result.estimated,
    ...(result.cacheHit && { cache_hit: true }),
  };
}

export async function streamCompletion(run, signal, complete) {
  const channel = new TransformStream();
  const writer = channel.writable.getWriter();
  const encoder = new TextEncoder();
  const controller = new AbortController();
  const requestSignal = AbortSignal.any([controller.signal, signal, AbortSignal.timeout(185000)]);
  const interrupted = new Promise((_, reject) => {
    if (requestSignal.aborted) reject(requestSignal.reason);
    else requestSignal.addEventListener("abort", () => reject(requestSignal.reason), { once: true });
  });
  interrupted.catch(() => {});
  writer.closed.catch((error) => controller.abort(error));
  const created = Math.floor(Date.now() / 1000);
  let streaming = false;
  let sentDelta = false;
  let publish;
  const response = new Promise((resolve) => { publish = resolve; });
  const emit = async (data) => {
    requestSignal.throwIfAborted();
    return Promise.race([writer.write(encoder.encode("data: " + data + "\n\n")), interrupted]);
  };

  function chunk({ id, provider, model, includeUsage }, choices, usage) {
    return emit(JSON.stringify({
      id: "chatcmpl-" + id,
      object: "chat.completion.chunk",
      created,
      provider,
      model,
      choices,
      ...(usage || includeUsage === true ? { usage: usage ?? null } : {}),
    }));
  }

  function openStream(id) {
    if (streaming) return;
    streaming = true;
    publish(new Response(channel.readable, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
        "X-Request-Id": id,
      },
    }));
  }

  const onProgress = ({ id, model, nextModel }) => {
    openStream(id);
    return emit(JSON.stringify({ progress: { model, nextModel } }));
  };

  const onDelta = async (metadata, content) => {
    openStream(metadata.id);
    if (!sentDelta) {
      sentDelta = true;
      await chunk(metadata, [{ index: 0, delta: { role: "assistant" }, finish_reason: null }]);
    }
    const delta = typeof content === "string" ? { content } : content;
    await chunk(metadata, [{ index: 0, delta, finish_reason: null }]);
  };

  function emitError(outcome) {
    const body = complete ? completionError(outcome) : { error: { message: outcome.error } };
    return emit(JSON.stringify(body));
  }

  void (async () => {
    try {
      const outcome = await run(requestSignal, onDelta, onProgress);
      if (outcome.error) {
        if (streaming) await emitError(outcome);
        else publish(errorResponse(outcome, Boolean(complete)));
      } else if (!outcome.stream && complete) {
        publish(complete(outcome));
      } else {
        const { id, result, includeUsage } = outcome;
        const metadata = { id, model: result.model, provider: result.provider, includeUsage };
        if (!sentDelta) {
          if (result.content) await onDelta(metadata, result.content);
          if (result.toolCalls) await onDelta(metadata, {
            tool_calls: result.toolCalls.map((call, index) => ({ index, ...call })),
          });
          if (result.functionCall) await onDelta(metadata, { function_call: result.functionCall });
        }
        await chunk(metadata, [{ index: 0, delta: {}, finish_reason: complete ? completionFinishReason(result.finishReason) : result.finishReason ?? "stop" }]);
        if (includeUsage !== false) await chunk(metadata, [], completionUsage(result));
        await emit("[DONE]");
      }
    } catch {
      const outcome = { status: 502, error: "The response stream was interrupted." };
      if (streaming) await emitError(outcome).catch(() => {});
      else publish(errorResponse(outcome, Boolean(complete)));
    } finally {
      if (requestSignal.aborted) void writer.abort(requestSignal.reason).catch(() => {});
      else await writer.close().catch(() => {});
    }
  })();
  return response;
}


export function completionBody({ id, result }) {
  return {
    id: "chatcmpl-" + id,
    object: "chat.completion",
    model: result.model,
    provider: result.provider,
    created: Math.floor(Date.now() / 1000),
    choices: [{
      index: 0,
      message: {
        role: "assistant", content: result.content,
        ...(result.toolCalls && { tool_calls: result.toolCalls }),
        ...(result.functionCall && { function_call: result.functionCall }),
      },
      finish_reason: completionFinishReason(result.finishReason),
    }],
    usage: completionUsage(result),
  };
}
