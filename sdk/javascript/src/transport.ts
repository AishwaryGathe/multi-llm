import type { ClientOptions, RetryOptions } from "./types.js";

interface ErrorEnvelope {
  message?: unknown;
  type?: unknown;
  code?: unknown;
  param?: unknown;
}

interface ErrorDetails {
  status?: number;
  requestId?: string | null;
  type?: string;
  code?: string;
  param?: string;
  cause?: unknown;
}

export class APIError extends Error {
  readonly status: number | null;
  readonly requestId: string | null;
  readonly type: string | null;
  readonly code: string | null;
  readonly param: string | null;

  constructor(message: string, details: ErrorDetails = {}) {
    super(message, { cause: details.cause });
    this.name = "APIError";
    this.status = details.status ?? null;
    this.requestId = details.requestId ?? null;
    this.type = details.type ?? null;
    this.code = details.code ?? null;
    this.param = details.param ?? null;
  }
}

const transient = new Set([408, 429, 500, 502, 503, 504]);

function asString(value: unknown) {
  return typeof value === "string" ? value : undefined;
}

export function envelopeError(body: unknown, response: Response, message: string) {
  const error = (body as { error?: ErrorEnvelope } | null)?.error;
  return new APIError(asString(error?.message) ?? message, {
    status: response.status,
    requestId: response.headers.get("x-request-id"),
    type: asString(error?.type),
    code: asString(error?.code),
    param: asString(error?.param),
  });
}

export function transportError(cause: unknown, signal: AbortSignal, requestId?: string | null) {
  if (!signal.aborted && cause instanceof APIError) return cause;
  const timedOut = signal.aborted && signal.reason?.name === "TimeoutError";
  return new APIError(timedOut ? "Request deadline exceeded" :
    signal.aborted ? "Request canceled" : "Network request failed", {
    requestId, cause,
    code: timedOut ? "timeout" : signal.aborted ? "aborted" : "network_error",
  });
}

function unsignedInteger(value: number, label: string, min: number, max: number) {
  if (!Number.isSafeInteger(value) || value < min || value > max)
    throw new RangeError(label + " must be an integer from " + min + " to " + max);
  return value;
}

function retryDelay(response: Response | undefined, attempt: number) {
  const retryAfter = response?.headers.get("retry-after")?.trim();
  if (retryAfter) {
    if (/^\d+$/.test(retryAfter)) return Number(retryAfter) * 1000;
    const time = Date.parse(retryAfter);
    if (!Number.isNaN(time)) return Math.max(0, time - Date.now());
  }
  return 250 * 2 ** attempt;
}

async function wait(delay: number, signal: AbortSignal) {
  signal.throwIfAborted();
  if (delay <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, Math.min(delay, 2147483647));
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", abort, { once: true });
  });
}

interface SendOptions extends RetryOptions {
  method?: "GET" | "POST" | "DELETE";
  body?: unknown;
  idempotencyKey?: string;
  retryDefault?: number;
}

export class Transport {
  readonly #baseURL: string;
  readonly #apiKey: string;
  readonly #fetch: typeof fetch;
  readonly #timeout: number;
  readonly readRetries: number;

  constructor(options: ClientOptions) {
    const url = new URL(options.baseURL);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash)
      throw new TypeError("baseURL must be an HTTP(S) URL without credentials, query, or fragment");
    if (!options.apiKey?.trim()) throw new TypeError("apiKey is required");
    this.#baseURL = url.href.replace(/\/+$/, "");
    this.#apiKey = options.apiKey;
    this.#fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.#timeout = unsignedInteger(options.timeoutMs ?? 200_000, "timeoutMs", 1, 2147483647);
    this.readRetries = unsignedInteger(options.maxRetries ?? 0, "maxRetries", 0, 5);
  }

  async send(path: string, options: SendOptions = {}) {
    const timeout = AbortSignal.timeout(unsignedInteger(
      options.timeoutMs ?? this.#timeout, "timeoutMs", 1, 2147483647));
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    const retries = unsignedInteger(options.maxRetries ?? options.retryDefault ?? 0, "maxRetries", 0, 5);
    const method = options.method ?? "GET";
    const headers = new Headers({ Authorization: "Bearer " + this.#apiKey });
    const body = options.body === undefined ? undefined : JSON.stringify(options.body);
    if (body !== undefined) headers.set("Content-Type", "application/json");
    if (options.idempotencyKey !== undefined) headers.set("Idempotency-Key", options.idempotencyKey);
    let requestId: string | null = null;
    try {
      for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted();
        let response: Response;
        try {
          response = await this.#fetch(this.#baseURL + path, { method, headers, body, signal, redirect: "error" });
        } catch (cause) {
          if (signal.aborted || attempt >= retries) throw cause;
          await wait(retryDelay(undefined, attempt), signal);
          continue;
        }
        requestId = response.headers.get("x-request-id");
        if (response.ok) return { response, signal };
        if (transient.has(response.status) && attempt < retries) {
          void response.body?.cancel().catch(() => {});
          await wait(retryDelay(response, attempt), signal);
          continue;
        }
        let error: unknown;
        try { error = await response.json(); }
        catch (cause) { signal.throwIfAborted(); }
        throw envelopeError(error, response, "HTTP " + response.status);
      }
    } catch (cause) {
      throw transportError(cause, signal, requestId);
    }
  }

  async json<T>(path: string, options?: SendOptions): Promise<T> {
    const { response, signal } = await this.send(path, options);
    try {
      const value = await response.json() as T;
      signal.throwIfAborted();
      return value;
    } catch (cause) {
      if (signal.aborted) throw transportError(cause, signal, response.headers.get("x-request-id"));
      throw new APIError("Invalid JSON response", {
        status: response.status, requestId: response.headers.get("x-request-id"), code: "invalid_response", cause,
      });
    }
  }
}
