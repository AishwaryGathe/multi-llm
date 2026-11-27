import { readToolCalls, toolDeltaAccumulator } from "./chat-tools.js";
import { sseData } from "./sse.js";
import { isCloudflareAccountId, providers } from "./provider-config.js";
import { verifyStructuredOutput } from "./structured-output.js";
import { quotaError } from "./quota.js";

function hostedError(provider, status, body, retryAfter) {
  const { name } = providers[provider];
  const unavailable = [404, 410, 503].includes(status) || (provider === "openrouter" && status === 502);
  if (unavailable || status === 402 || status === 429) {
    const error = quotaError(
      unavailable ? name + " model unavailable (HTTP " + status + ")"
        : name + " quota or rate limit reached",
      retryAfter,
    );
    error.upstreamStatus = status;
    error.account = status === 402 ||
      (status === 429 && (
        provider === "inception" ||
        (provider === "cloudflare" && /\b3036\b/.test(body)) ||
        (provider === "openrouter" && /free-models-per-day|daily (?:free|request) limit/i.test(body))
      )) ||
      /account|organization|org.quota|api.key.{0,30}(?:limit|quota)|insufficient.credit/i.test(body);
    error.rateLimited = status === 429;
    return error;
  }

  const invalidGoogleKey = provider === "gemini" && status === 400 &&
    /API_KEY_INVALID|API key not valid/i.test(body);
  return Object.assign(new Error(name + " returned HTTP " + status), {
    status: 502,
    upstreamStatus: invalidGoogleKey ? 401 : status,
  });
}

export async function hostedChat(provider, credential, [prompt, maxTokens, chatRequest], model, signal, onDelta, onHeaders) {
  const { name: label, url, tokenField = "max_tokens", reasoningEffort } = providers[provider];
  if (provider === "cloudflare" && !isCloudflareAccountId(credential.accountId))
    throw Object.assign(new Error("Cloudflare account ID is missing or invalid."), { status: 502 });
  const endpoint = provider === "cloudflare"
    ? "https://api.cloudflare.com/client/v4/accounts/" + credential.accountId + "/ai/v1/chat/completions"
    : url;
  const toolConfig = chatRequest?.toolConfig;
  const structured = chatRequest?.structured;
  const response = await fetch(endpoint, {
    method: "POST",
    signal,
    redirect: "error",
    headers: {
      Authorization: "Bearer " + credential.key,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages: chatRequest?.messages ?? [{ role: "user", content: prompt }],
      [tokenField]: maxTokens,
      ...(reasoningEffort && { reasoning_effort: reasoningEffort }),
      ...(toolConfig?.tools && { tools: toolConfig.tools, parallel_tool_calls: (toolConfig.maxCalls ?? 1) > 1 }),
      ...(toolConfig?.choice !== undefined && { tool_choice: toolConfig.choice }),
      ...(structured && { response_format: structured.format }),
      stream: Boolean(onDelta),
    }),
  });
  onHeaders?.(response.headers);
  if (!response.ok) {
    const body = await response.text();
    throw hostedError(provider, response.status, body, response.headers.get("retry-after"));
  }
  let content = "";
  let usage;
  let toolCalls;
  let finishReason;
  if (onDelta && response.headers.get("content-type")?.includes("text/event-stream")) {
    let done = false;
    const toolStream = toolDeltaAccumulator(toolConfig, label);
    for await (const event of sseData(response.body)) {
      if (event === "[DONE]") {
        done = true;
        break;
      }
      const payload = JSON.parse(event);
      if (payload.error && provider === "openrouter" && [402, 404, 429, 502, 503].includes(Number(payload.error.code)))
        throw hostedError(provider, Number(payload.error.code), String(payload.error.message ?? ""));
      if (provider === "groq" && payload.error?.code === "rate_limit_exceeded")
        throw hostedError(provider, 429, String(payload.error.message ?? ""));
      if (payload.error)
        throw Object.assign(new Error(label + " stream returned an error"), { status: 502 });
      const choice = payload.choices?.[0];
      if (payload.usage) usage = payload.usage;
      if (payload.x_groq?.usage) usage = payload.x_groq.usage;
      if (choice?.finish_reason) finishReason = choice.finish_reason;
      const deltas = choice?.delta?.tool_calls;
      if (deltas != null && (!Array.isArray(deltas) || deltas.length))
        await onDelta(toolStream.append(deltas));
      if (typeof choice?.delta?.content === "string" && choice.delta.content) {
        content += choice.delta.content;
        await onDelta(choice.delta.content);
      }
    }
    if (!done && !finishReason)
      throw Object.assign(new Error(label + " stream ended early"), { status: 502 });
    toolCalls = toolStream.finish(finishReason, done);
  } else {
    const body = await response.json();
    const choice = body.choices?.[0];
    content = choice?.message?.content;
    finishReason = choice?.finish_reason;
    if (structured) verifyStructuredOutput(structured, choice?.message, finishReason);
    toolCalls = readToolCalls(choice?.message, finishReason, toolConfig, label);
    usage = body.usage;
  }
  if (toolCalls) {
    if (content == null || content === "") content = null;
    finishReason = toolConfig.legacy ? "function_call" : "tool_calls";
  }
  if (toolCalls ? content !== null && typeof content !== "string"
    : typeof content !== "string" || !content.trim())
    throw Object.assign(new Error("Invalid " + label + " response"), { status: 502 });
  const measured = [usage?.prompt_tokens, usage?.completion_tokens]
    .every((value) => Number.isSafeInteger(value) && value >= 0);
  return {
    content,
    ...(toolCalls && (toolConfig.legacy
      ? { functionCall: toolCalls[0].function }
      : { toolCalls })),
    input: measured ? usage.prompt_tokens : (chatRequest?.estimatedInput ?? Math.ceil(Array.from(prompt).length / 4)),
    output: measured ? usage.completion_tokens : Math.ceil(Array.from((content ?? "") + (toolCalls ? JSON.stringify(toolCalls) : "")).length / 4),
    estimated: !measured,
    finishReason,
  };
}
