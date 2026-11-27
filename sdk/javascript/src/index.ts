import { completionStream } from "./stream.js";
import { Transport } from "./transport.js";
import type {
  ChatCompletion, ChatCompletionChunk, ChatCompletionParams, ClientOptions, Conversation,
  ConversationTurn, ConversationTurnParams, MessagePage, MessagePageOptions, Model,
  ModelList, RequestOptions, RetryOptions, TurnOptions,
} from "./types.js";

export { APIError } from "./transport.js";
export type * from "./types.js";

function segment(id: string) {
  if (!id || id === "." || id === "..") throw new TypeError("A valid resource ID is required");
  return encodeURIComponent(id);
}

const conversationsPath = "/multi-llm/conversations";
const conversationPath = (id: string) => conversationsPath + "/" + segment(id);

export class MultiLLM {
  readonly #transport: Transport;

  constructor(options: ClientOptions) {
    this.#transport = new Transport(options);
  }

  readonly chat = {
    completions: { create: this.#createCompletion.bind(this) },
  };

  #read<T>(path: string, options?: RetryOptions) {
    return this.#transport.json<T>(path, {
      signal: options?.signal, timeoutMs: options?.timeoutMs, maxRetries: options?.maxRetries,
      retryDefault: this.#transport.readRetries,
    });
  }

  readonly models = {
    list: (options?: RetryOptions) =>
      this.#read<ModelList>("/models", options),
    retrieve: (id: string, options?: RetryOptions) =>
      this.#read<Model>("/models/" + segment(id), options),
  };

  readonly conversations = {
    create: (options?: RequestOptions) =>
      this.#transport.json<Conversation>(conversationsPath, {
        signal: options?.signal, timeoutMs: options?.timeoutMs, method: "POST",
      }),
    get: (id: string, options?: RetryOptions) =>
      this.#read<Conversation>(conversationPath(id), options),
    listMessages: (id: string, page: MessagePageOptions = {}, options?: RetryOptions) => {
      const query = new URLSearchParams();
      if (page.after !== undefined) query.set("after", page.after);
      if (page.limit !== undefined) query.set("limit", String(page.limit));
      const suffix = query.size ? "?" + query : "";
      return this.#read<MessagePage>(conversationPath(id) + "/messages" + suffix, options);
    },
    delete: async (id: string, options?: RequestOptions): Promise<void> => {
      const { response } = await this.#transport.send(conversationPath(id), {
        signal: options?.signal, timeoutMs: options?.timeoutMs, method: "DELETE",
      });
      void response.body?.cancel().catch(() => {});
    },
    turn: (id: string, params: ConversationTurnParams, options: TurnOptions) => {
      if (!/^[\x21-\x7e]{1,128}$/.test(options?.idempotencyKey ?? ""))
        throw new TypeError("idempotencyKey must contain 1 to 128 visible ASCII characters");
      return this.#transport.json<ConversationTurn>(conversationPath(id) + "/turns", {
        signal: options.signal, timeoutMs: options.timeoutMs, maxRetries: options.maxRetries,
        idempotencyKey: options.idempotencyKey, method: "POST", body: params,
      });
    },
  };

  #createCompletion(params: ChatCompletionParams & { stream: true }, options?: RequestOptions):
    Promise<AsyncIterable<ChatCompletionChunk>>;
  #createCompletion(params: ChatCompletionParams & { stream?: false }, options?: RequestOptions):
    Promise<ChatCompletion>;
  #createCompletion(params: ChatCompletionParams, options?: RequestOptions):
    Promise<ChatCompletion | AsyncIterable<ChatCompletionChunk>>;
  async #createCompletion(params: ChatCompletionParams, options?: RequestOptions):
    Promise<ChatCompletion | AsyncIterable<ChatCompletionChunk>> {
    const request = { signal: options?.signal, timeoutMs: options?.timeoutMs, method: "POST" as const, body: params };
    if (!params.stream) return this.#transport.json<ChatCompletion>("/chat/completions", request);
    const { response, signal } = await this.#transport.send("/chat/completions", request);
    return completionStream(response, signal);
  }
}

export default MultiLLM;
