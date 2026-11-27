# Multi-LLM JavaScript SDK

An ESM client for Node.js 22+ with TypeScript declarations and no runtime dependencies. This preview builds an installable tarball under the provisional name `@multi-llm/sdk`.

```sh
npm --prefix sdk/javascript ci
(cd sdk/javascript && npm pack)
# From your application directory
npm install /path/to/sdk/javascript/multi-llm-sdk-0.1.0.tgz
```

```ts
import MultiLLM from "@multi-llm/sdk";

const client = new MultiLLM({
  baseURL: "http://localhost:3000/v1",
  apiKey: process.env.MULTI_LLM_API_KEY!,
});

const { data: models } = await client.models.list();
const model = await client.models.retrieve(models[0].id);
const messages = [{ role: "user", content: "Say hello" }] as const;
const completion = await client.chat.completions.create({ model: model.id, messages });
console.log(completion.choices[0].message.content);

const stream = await client.chat.completions.create({
  model: model.id,
  messages,
  stream: true,
  stream_options: { include_usage: true },
});
for await (const chunk of stream) {
  const text = chunk.choices[0]?.delta.content;
  if (text) process.stdout.write(text);
}
```

The SDK exposes raw typed chunks, including indexed function call deltas. Accumulate deltas by index and wait for the stream to finish successfully before executing a function. Streams throw on malformed events, server errors, and connections that close before `[DONE]`.

Use `conversations.create()`, `get(id)`, `listMessages(id, { after, limit })`, and `delete(id)` for stored resources. Submit buffered turns with `conversations.turn(id, params, { idempotencyKey })`.

```ts
const conversation = await client.conversations.create();
const turn = await client.conversations.turn(conversation.id, {
  model: model.id,
  expected_revision: conversation.revision,
  message: { role: "user", content: "Remember that my name is Ada." },
}, { idempotencyKey: "remember-name-1", maxRetries: 1 });
console.log(turn.revision);
```

Pass `signal` or `timeoutMs` in request options. The default deadline is 200 seconds and spans retries and streaming reads. Errors use `APIError` with `status`, `requestId`, `type`, `code`, and `param` when available. A deadline uses code `timeout` and a caller abort uses `aborted`.

Retries default to zero. Client-level `maxRetries` applies to reads only. To retry a stored turn, supply `maxRetries` on that call and reuse its idempotency key and payload. Reads and opted-in turns retry transient HTTP responses and network errors, honoring `Retry-After` within the request deadline. Chat completions, conversation creation, and deletion execute once.
