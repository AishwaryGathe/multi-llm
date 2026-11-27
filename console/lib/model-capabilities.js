import { matchesRoutingModel, routingModelId } from "./routing-models.js";

export const capabilityCatalogVersion = 3;

const groqGptOss = Object.freeze({
  features: Object.freeze(["message_history", "function_tools", "streamed_function_tools", "json_object", "json_schema", "strict_json_schema"]),
  context_tokens: 131072,
  min_output_tokens: 1,
  max_output_tokens: 65536,
  verified_at: "2026-11-27",
  sources: Object.freeze([
    "https://console.groq.com/docs/models",
    "https://console.groq.com/docs/tool-use/overview",
    "https://console.groq.com/docs/structured-outputs",
    "Multi-LLM conformance T-002, T-008, T-009, T-016",
  ]),
});

const geminiFlashLite = Object.freeze({
  features: Object.freeze(["inline_images", "message_history"]),
  context_tokens: 1048576,
  min_output_tokens: 1,
  max_output_tokens: 1024,
  verified_at: "2026-11-27",
  sources: Object.freeze([
    "https://ai.google.dev/gemini-api/docs/openai",
    "https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-lite",
    "Multi-LLM conformance T-022",
  ]),
});

const catalog = new Map([
  ["gemini:gemini-3.1-flash-lite", geminiFlashLite],
  ["groq:openai/gpt-oss-20b", groqGptOss],
  ["groq:openai/gpt-oss-120b", groqGptOss],
]);

export function deploymentCapabilities(deployment) {
  return catalog.get(routingModelId(deployment)) ?? null;
}

export function capabilityMismatch(request, deployment) {
  if (!request) return;
  if (request.model && !matchesRoutingModel(request.model, deployment))
    return { field: "model", code: "model_not_allowed" };

  const capabilities = deploymentCapabilities(deployment);
  for (const { feature, field } of request.requirements) {
    if (!capabilities?.features.includes(feature))
      return { field, code: "unsupported_capability:" + feature };
  }

  // Unverified deployments retain the legacy single-message allowance.
  const minimum = capabilities?.min_output_tokens ?? (deployment.provider === "gemma" ? 32 : 1);
  const maximum = capabilities?.max_output_tokens ?? 1024;
  if (request.maxTokens < minimum || request.maxTokens > maximum)
    return { field: request.tokenField, code: "output_limit" };
  if (capabilities && request.contextInput + request.maxTokens > capabilities.context_tokens)
    return { field: request.tokenField, code: "context_limit" };
}
