export interface RequestOptions {
  signal?: AbortSignal;
  /** Deadline for the entire operation, including retries and stream consumption. */
  timeoutMs?: number;
}

export interface RetryOptions extends RequestOptions {
  /** Retries after the first attempt, from 0 to 5. */
  maxRetries?: number;
}

export interface TurnOptions extends RetryOptions {
  idempotencyKey: string;
}

export interface ClientOptions extends Pick<RetryOptions, "timeoutMs" | "maxRetries"> {
  apiKey: string;
  /** Gateway base URL including /v1. */
  baseURL: string;
  fetch?: typeof fetch;
}

export interface TextPart {
  type: "text";
  text: string;
}

export interface UserMessage {
  role: "user";
  content: string | readonly TextPart[];
}

export interface ImagePart {
  type: "image_url";
  image_url: { url: string; detail?: "auto" };
}

export interface VisionUserMessage {
  role: "user";
  content: readonly (TextPart | ImagePart)[];
}

export interface ToolResult {
  role: "tool";
  tool_call_id: string;
  content: string;
}

export interface FunctionCall {
  name: string;
  arguments: string;
}

export interface ToolCall {
  id: string;
  type: "function";
  function: FunctionCall;
}

export type ChatMessage =
  | UserMessage
  | VisionUserMessage
  | { role: "system" | "developer"; content: string | readonly TextPart[] }
  | { role: "assistant"; content: string | readonly TextPart[] | null; tool_calls?: readonly ToolCall[]; function_call?: FunctionCall }
  | ToolResult
  | { role: "function"; name: string; content: string };

export interface FunctionDefinition {
  name: string;
  description?: string;
  parameters?: Record<string, unknown>;
  strict?: false | null;
}

export interface FunctionTool {
  type: "function";
  function: FunctionDefinition;
}

export type ToolChoice = "none" | "auto" | "required" | { type: "function"; function: { name: string } };

export interface InferenceOptions {
  model?: string;
  max_tokens?: number;
  max_completion_tokens?: number;
  tools?: readonly FunctionTool[];
  tool_choice?: ToolChoice;
  parallel_tool_calls?: false;
}

export type ResponseFormat =
  | { type: "text" | "json_object" }
  | { type: "json_schema"; json_schema: {
      name: string;
      schema: Record<string, unknown>;
      description?: string;
      strict?: boolean;
    } };

export interface ChatCompletionParams extends InferenceOptions {
  messages: readonly ChatMessage[];
  stream?: boolean;
  stream_options?: { include_usage?: boolean } | null;
  response_format?: ResponseFormat;
  n?: 1;
  functions?: readonly FunctionDefinition[];
  function_call?: "none" | "auto" | { name: string };
}

export interface CompletionUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  estimated: boolean;
  cache_hit?: true;
}

export type FinishReason = "stop" | "length" | "content_filter" | "tool_calls" | "function_call";

interface ResponseMetadata {
  id: string;
  model: string;
  provider: string;
  created: number;
}

export interface CompletionMessage {
  role: "assistant";
  content: string | null;
  tool_calls?: ToolCall[];
  function_call?: FunctionCall;
}

export interface ChatCompletion extends ResponseMetadata {
  object: "chat.completion";
  choices: { index: number; message: CompletionMessage; finish_reason: FinishReason }[];
  usage: CompletionUsage;
}

export interface ToolCallDelta {
  index: number;
  id?: string;
  type?: "function";
  function?: Partial<FunctionCall>;
}

export interface ChatCompletionChunk extends ResponseMetadata {
  object: "chat.completion.chunk";
  choices: {
    index: number;
    delta: { role?: "assistant"; content?: string | null; tool_calls?: ToolCallDelta[]; function_call?: Partial<FunctionCall> };
    finish_reason: FinishReason | null;
  }[];
  usage?: CompletionUsage | null;
}

export interface Model {
  id: string;
  object: "model";
  created: number;
  owned_by: string;
}

export interface ModelList {
  object: "list";
  data: Model[];
}

export interface Conversation {
  id: string;
  revision: number;
  created_at: string;
  updated_at: string;
  expires_at: string;
}

export interface MessagePageOptions {
  after?: string;
  limit?: number;
}

export interface MessagePage {
  messages: { position: string; message: ChatMessage; created_at: string }[];
  next_cursor: string | null;
  has_more: boolean;
}

export type ConversationTurnParams = InferenceOptions & { expected_revision: number } & (
  | { message: UserMessage; tool_results?: never }
  | { tool_results: readonly ToolResult[]; message?: never }
);

export interface ConversationTurn {
  conversation_id: string;
  revision: number;
  completion: ChatCompletion;
}
