import { normalizeToolHistory, normalizeTools, toolFields } from "./chat-tools.js";
import { normalizeResponseFormat } from "./structured-output.js";
import { imageRequestLimit, readImagePart } from "./image-parts.js";
import { readJson } from "./space.js";

const fields = new Set(["model", "messages", "max_tokens", "max_completion_tokens", "stream", "stream_options", "n", "response_format", ...toolFields]);
const roles = new Set(["system", "developer", "user", "assistant"]);
function invalid(param, message) {
  throw Object.assign(new Error(message), { status: 400, param });
}

function normalizeMessage(message, images) {
  if (!roles.has(message?.role) || Object.keys(message).some((key) => key !== "role" && key !== "content"))
    invalid("messages", "Messages must contain a supported role and text content");
  const { role, content } = message;
  if (typeof content === "string" && content.trim()) return { role, content };
  if (Array.isArray(content) && images) images.parts += content.length;
  if (Array.isArray(content) && content.some((part) => part?.type === "image_url")) {
    if (!images || role !== "user")
      invalid("messages", "Inline images are supported only in stateless user messages");
    if (images.parts > 32) invalid("messages", "An image request can contain at most 32 content parts");
    const parts = content.map((part) => {
      if (part?.type === "image_url") return readImagePart(part, images, invalid);
      if (part?.type !== "text" || typeof part.text !== "string" ||
          Object.keys(part).some((key) => !["type", "text"].includes(key)))
        invalid("messages", "Image messages accept text and image_url parts");
      return { type: "text", text: part.text };
    });
    return { role, content: parts };
  }
  if (Array.isArray(content) && content.length && content.every((part) =>
    part?.type === "text" && typeof part.text === "string" &&
    Object.keys(part).every((key) => key === "type" || key === "text"))) {
    const text = content.map((part) => part.text).join("");
    if (text.trim()) return { role, content: text };
  }
  invalid("messages", "Message content must be nonempty text");
}

export async function readChatRequest(request) {
  let bytes;
  const input = await readJson(request, imageRequestLimit, { onSize: (size) => { bytes = size; } });
  return normalizeChatRequest(input, { allowImages: true, bodyBytes: bytes });
}

export function normalizeChatRequest(input, { allowImages = false, bodyBytes = 0 } = {}) {
  const images = { count: 0, parts: 0, bytes: 0, pixels: 0, encoded: 0, tokens: 0 };
  for (const field of Object.keys(input)) {
    if (!fields.has(field)) invalid(field, "Unsupported request field");
  }
  if (input.model !== undefined && (typeof input.model !== "string" || !input.model.trim()))
    invalid("model", "model must be a nonempty string");
  if (input.stream !== undefined && typeof input.stream !== "boolean")
    invalid("stream", "stream must be a boolean");
  if (input.n !== undefined && input.n !== 1)
    invalid("n", "Only one completion is supported");
  const options = input.stream_options;
  if (options !== undefined && options !== null) {
    if (input.stream !== true || typeof options !== "object" || Array.isArray(options) ||
        Object.keys(options).some((key) => key !== "include_usage") ||
        (options.include_usage !== undefined && typeof options.include_usage !== "boolean"))
      invalid("stream_options", "stream_options requires stream: true and supports boolean include_usage");
  }
  if (!Array.isArray(input.messages) || !input.messages.length)
    invalid("messages", "Send at least one message");
  const toolConfig = normalizeTools(input, invalid);
  const { messages, hasToolHistory } = normalizeToolHistory(input.messages, toolConfig.legacy,
    (message) => normalizeMessage(message, allowImages ? images : null), invalid);
  if (bodyBytes - images.encoded > 65536)
    throw Object.assign(new Error("Request body is too large"), { status: 413 });
  if (images.count && images.parts > 32) invalid("messages", "An image request can contain at most 32 content parts");
  const usesTools = Boolean(toolConfig.tools || hasToolHistory || toolConfig.choice);
  const structured = normalizeResponseFormat(input.response_format);
  if (structured && (input.stream || usesTools))
    invalid("response_format", "JSON response formats require a buffered request without tools");
  if (structured?.feature === "json_object" &&
      !messages.some(({ content }) => /\bjson\b/i.test(content ?? "")))
    invalid("response_format", "JSON object mode requires an instruction mentioning JSON");
  if (!messages.some(({ role }) => role === "user"))
    invalid("messages", "Send at least one user message");

  const tokenField = input.max_completion_tokens === undefined ? "max_tokens" : "max_completion_tokens";
  if (input.max_tokens !== undefined && input.max_completion_tokens !== undefined)
    invalid(tokenField, "Specify only one output token allowance");
  const maxTokens = input[tokenField] === undefined ? 256 : input[tokenField];
  const minimum = tokenField === "max_tokens" ? 32 : 1;
  if (!Number.isSafeInteger(maxTokens) || maxTokens < minimum || maxTokens > 65536)
    invalid(tokenField, "Output allowance must be an integer between " + minimum + " and 65536");

  const legacy = messages.length === 1 && !usesTools && !images.count;
  const requirements = [];
  if (images.count) requirements.push({ feature: "inline_images", field: "messages" });
  if (structured) requirements.push({ feature: structured.feature, field: "response_format" });
  if (usesTools) requirements.push({
    feature: input.stream ? "streamed_function_tools" : "function_tools", field: "tools",
  });
  if (messages.length > 1) requirements.push({ feature: "message_history", field: "messages" });
  const prompt = legacy ? messages[0].content : "";
  const framing = 16;
  const toolPrompt = toolConfig.tools ? JSON.stringify(toolConfig.tools) : "";
  const formatPrompt = structured ? JSON.stringify(structured.format) : "";
  const messageText = messages.map((message) =>
    message.tool_calls || message.tool_call_id ? JSON.stringify(message) :
      Array.isArray(message.content) ? message.content.map(({ text }) => text ?? "").join(" ") : message.content);
  const estimatedInput = messageText.reduce((sum, content) =>
    sum + Math.ceil(Array.from(content).length / 4) + (legacy ? 0 : framing),
    Math.ceil(Array.from(toolPrompt + formatPrompt).length / 4) + images.tokens);
  // UTF-8 bytes plus framing provide context headroom on byte-tokenized deployments.
  const contextInput = messageText.reduce((sum, content) =>
    sum + Buffer.byteLength(content) + framing, framing + Buffer.byteLength(toolPrompt + formatPrompt) + images.tokens);
  const model = [undefined, "auto", "gemma-4-e2b"].includes(input.model) ? undefined : input.model;
  return {
    data: [prompt, maxTokens, { messages, model, maxTokens, tokenField, requirements, estimatedInput, contextInput, imageCount: images.count, structured, toolConfig: usesTools ? toolConfig : undefined }],
    stream: input.stream === true,
    includeUsage: options == null ? undefined : options.include_usage === true,
  };
}
