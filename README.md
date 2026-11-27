---
title: Gemma4 Api
emoji: 🏃
colorFrom: gray
colorTo: indigo
sdk: gradio
sdk_version: 6.32.0
python_version: '3.12'
app_file: app.py
pinned: false
suggested_hardware: zero-a10g
---

# Multi-LLM

Multi-LLM is a small AI inference gateway you host yourself. Your apps talk to one API, and Multi-LLM checks the key, enforces limits, picks a model that's allowed to answer, and logs what happened. There's an admin console for providers, keys, routing, usage and speed.

This repo also holds a Gradio app that serves Gemma 4 on Hugging Face ZeroGPU. The gateway lives in [`console/`](console/) and can use that Space as one of its upstream providers.

- [What it does](#what-it-does)
- [Getting started](#getting-started)
- [The console](#the-console)
- [Providers](#providers)
- [Products, limits and keys](#products-limits-and-keys)
- [Routing and fallback](#routing-and-fallback)
- [API reference](#api-reference)
- [Inference workers](#inference-workers)
- [Audit log and metrics](#audit-log-and-metrics)
- [Architecture](#architecture)
- [Configuration and operations](#configuration-and-operations)
- [Hugging Face Space](#hugging-face-space)
- [Troubleshooting](#troubleshooting)
- [Author](#author)

## What it does

Everything on the [roadmap](docs/plan/PROGRESS.md) is built (24 tasks). The API follows OpenAI's Chat Completions and Models endpoints. Conversations and agent runs are Multi-LLM's own endpoints, since OpenAI has no equivalent.

- **OpenAI-style chat API**: buffered and SSE responses, usage counts, OpenAI-shaped errors. Groq models allow up to 65,536 output tokens.
- **Multi-turn chat**: send the history yourself, or use [stored conversations](#conversations).
- **SDKs**: [JavaScript](sdk/javascript/README.md) and [Python](sdk/python/README.md), installable locally.
- **Function calling** on supported Groq models, buffered or streamed.
- **Model discovery and capability-aware routing**: requests only go to models that can handle them.
- **Quota tracking**: per credential and model for Groq, cooldowns for everyone else.
- **Quality-aware routing** from offline evals, gated by a holdout check.
- **Structured JSON output** (JSON object and JSON Schema) on supported Groq models.
- **Agent runs**: durable, bounded, with checkpoints, event replay and cancel.
- **Semantic cache**, opt-in per product.
- **Image input** (PNG/JPEG) on Gemini 3.1 Flash-Lite.
- **Read-only MCP tools** for agent runs, approved per workspace.
- **Workspaces** with isolated projects and data.
- **Distributed workers** backed by a PostgreSQL queue.

## Getting started

You need Node.js 22+, npm, Docker with Compose, and a key for at least one provider.

1. Set up the environment:

   ```sh
   cd console
   cp .env.example .env
   ```

   Put a random hex string in `POSTGRES_PASSWORD` and the same value in `DATABASE_URL`. Pick a different `ADMIN_PASSWORD`. Generate `PROVIDER_CREDENTIALS_KEY` with `openssl rand -hex 32`. All the variables are listed [below](#environment-variables).

2. Start the database and the console:

   ```sh
   docker compose up -d --wait
   npm ci
   npm run dev
   ```

   Open [localhost:3000/login](http://localhost:3000/login) and sign in as `admin`. A fresh database sets itself up. If you're reusing an old volume, apply the [pending migrations](#database-migrations) first.

3. Send a request:

   - Go to **Providers**, open one, paste its key and hit **Verify and save**. Then pick it as the **Primary provider** under **Workspace routing** and save.
   - Go to **Chat** and send a message. The reply shows which model answered.
   - For the API, create a product under **Products**, issue a key, and try the [first request](#first-request). The `X-Request-Id` header lets you find it in **Audit log**.

## The console

| Page | What it's for |
| --- | --- |
| `/login` | Sign in as admin. |
| `/` | Lifetime totals, seven days of activity, provider traffic, recent products. |
| `/products` | List and create products. |
| `/products/<id>` | A product's routing, limits, keys and usage. |
| `/chat` | Try workspace routing, or pin a provider and model. |
| `/providers` | Connect providers, test keys, set the primary and fallback order. |
| `/providers/health` | Turn providers on or off, see 24-hour attempt metrics. |
| `/providers/health/models` | Compare model speed and reliability by request type. |
| `/audit` | Browse requests, filter by source, search by request ID. |
| `/audit/<id>` | One request and every provider and model it tried. |
| `/api-doc` | Integration example and a quick API check. |

**Sign-in.** There's one workspace admin account, `admin`, using `ADMIN_PASSWORD`. Ten attempts are allowed per five minutes, and a good sign-in resets that. The session is a 12-hour HTTP-only `SameSite=Lax` cookie (Secure on HTTPS and non-loopback hosts). Only a digest of the token is stored in PostgreSQL. Signing out revokes the session, and so does changing the admin password and restarting. API clients use bearer keys and don't touch any of this.

**Chat.**

- With **Workspace routing**, the saved provider order, fallback and speed priority apply. Choosing a provider restricts routing to it, and choosing a model pins it.
- History is kept in your browser's local storage. Clear the site data to wipe it on a shared machine.
- The request body is capped at 128 KiB, the composed prompt at 64,000 bytes, and the output at 1,024 tokens.
- **Continue response** asks the model to pick up where it stopped. If a stream dies after some text, you keep the partial reply along with the error. If it fails before any text arrives, your message is put back so you can retry.
- Chat has its own [timeouts](#chat-timeouts). Rate limits, concurrency limits and token budgets only apply to product API requests.

## Providers

Open **Providers → Provider connections**, expand a provider, enter its details and click **Verify and save**. The new key is checked before it replaces the old one, so a bad key never overwrites a working one. **Test connection** re-checks the stored key.

| Provider | Models | Setup |
| --- | --- | --- |
| Hugging Face | `gemma-4-e2b` via the ZeroGPU Space | A Hugging Face token. The check confirms the token works and can read the Space. |
| NVIDIA | Chat models from the bundled catalog | A hosted inference key. The check asks `nvidia/nemotron-3.5-bolt-e4b` for a short reply. |
| Inception | `mercury-3` | An Inception key. |
| Groq | `openai/gpt-oss-20b`, `openai/gpt-oss-120b` | A Groq key. |
| Cloudflare Workers AI | `@cf/meta/llama-3.1-8b-instruct`, `@cf/google/gemma-4-26b-a4b-it` | A 32-character account ID and a Workers AI token. |
| OpenRouter | `google/gemma-4-26b-a4b-it:free`, `nvidia/nemotron-3.5-lightning:free` | An OpenRouter key. I use explicit free model IDs so metrics map to the right models. |
| Google Gemini | `gemini-3.1-flash-lite` | A Gemini API key. Google has its own [pricing and data terms](https://ai.google.dev/gemini-api/docs/pricing). |

The definitions are in [`provider-config.js`](console/lib/provider-config.js) and the [NVIDIA catalog](console/lib/nvidia-catalog.json). Checks time out after 15 seconds, and each one sends a tiny prompt, so it can use a bit of quota. Billing and limits are whatever your provider account says.

Heads up: Inception says the Mercury API is available until December 28, 2026 ([details](https://docs.inceptionlabs.ai/support/wind-down)). If a route only has Mercury, review it before then.

Keys are encrypted in PostgreSQL with AES-256-GCM, using `PROVIDER_CREDENTIALS_KEY`. The browser only ever sees status, never key values. The Cloudflare account ID is stored as plain config.

To switch a provider off everywhere, use **Provider health → Provider availability**. The key stays saved for testing and for when you turn it back on.

### NVIDIA model settings

Under **Providers → NVIDIA model settings**, pick a strategy and click **Save routing**:

- **Rotate across all models** uses every eligible chat model in the catalog.
- **Rotate across selected models** uses the ones you tick. Search only filters the list, so ticked models stay ticked.
- **Use a single model** pins workspace NVIDIA attempts to one model.

Rotation uses a PostgreSQL cursor so each request starts at a different model. A model named explicitly in a product policy or chat request pins that attempt.

## Products, limits and keys

A product is the boundary for an application: its access, its routing and its limits. Make one per app or environment. Names are 1–80 characters, and all keys on a product share its limits and route.

### Routing

In the product's **Project routing** panel:

1. Choose **Inherit workspace routing**, or **Use a project model policy** and build an ordered list.
2. The first model is preferred and the rest are fallbacks. A list of one pins the product to that model.
3. Optionally turn on **Prioritize fast models**. Measured speed can then reorder the eligible route, with separate rankings for streaming and complete responses.
4. Click **Save routing**. It applies to every key on the product from the next request.

### Limits and budget

| Setting | Default | How it works |
| --- | --- | --- |
| Requests per minute | 5 | Rolling 60 seconds across all the product's keys. |
| Concurrent requests | 1 | Max in-flight requests. The Gemma Space also has its own one-at-a-time lock. |
| Monthly token budget | Unlimited | Leave blank for no limit. Resets at the start of each UTC month. |

With a budget set, Multi-LLM reserves estimated input tokens plus the requested output before calling the provider. Completed requests count their recorded usage, and failed ones release the reservation. Admissions are serialized per product with a PostgreSQL row lock. If a process dies mid-request, its reservation clears after four minutes.

If an upstream reports more tokens than were reserved, the month can end slightly over budget. Your provider's bill can also include attempts that never produced a result, since the console only tracks what Multi-LLM recorded.

### Keys

1. In **API keys**, optionally set an expiry (1–3,650 days, or blank for none) and click **Create API key**.
2. Copy the key right away. It's shown once, and only its SHA-256 digest and a display prefix are stored. Keep it in your app's server-side secrets.
3. **Created**, **Last used** and **Expires** show activity. A key counts as used as soon as it authenticates, even if the request fails afterwards.
4. To rotate, choose a 1-hour, 24-hour or 7-day overlap and click **Rotate key**. The old key keeps working until the overlap ends (never past its original expiry), and the new key inherits that expiry.
5. **Revoke key** stops it authenticating. Expired and revoked keys get HTTP 401.

## Routing and fallback

### How a request is routed

1. Multi-LLM logs the request, validates the caller and input, and checks limits for product requests.
2. It builds a route from the product policy, the workspace settings, or the explicit chat choice. With fallback on, the primary provider goes first, then the others in workspace order. Providers with no key, disabled, or on cooldown are skipped.
3. With speed priority on, models are promoted using the [fastest models](#fastest-models) ranking. Nothing is dropped, and a promoted model isn't retried within the same route.
4. It tries the first eligible model. Quota errors, rate limits and recognized availability errors can move on to the next one. Auth errors, client errors and unclear provider failures end the request.
5. Once visible text has started streaming, that provider is kept. A later failure becomes a stream error.
6. The serving provider and model, timing, outcome and token usage are recorded.

Cooldowns can apply to a model or to a whole provider account. A supported `Retry-After` is used, clamped between one second and one day, and the default is 60 seconds.

For Groq, documented quota headers are used to reserve capacity per credential and model before dispatch. Models without enough known capacity are skipped and logged as `provider_quota:<dimension>`. Stale or missing data falls back to the normal cooldown rules. ([Groq rate limits](https://console.groq.com/docs/rate-limits))

### Model quality evals

From `console/`, run the offline evaluator on the bundled fixture:

```sh
node scripts/evaluate-models.mjs test/roadmap/fixtures/quality.json
```

A suite has versioned cases with separate train and holdout requests. Each deployment gets one captured outcome per case plus the time the eval ran. A failed request counts as a sample with no pass. Structured correctness compares parsed JSON to the expected value. Instruction following checks exact text or required and forbidden phrases. Tool selection checks the function name and its JSON arguments.

The report keeps splits and task classes apart and shows sample count, passes, completions, score and p90 latency. Add `--persist` (with `DATABASE_URL` set) to save the run. Replaying a capture keeps its original timestamp, so bump the suite version if you change cases or labels. Only outcomes and aggregates are stored, never prompts or raw responses.

### Quality-aware routing

For a custom project policy with speed priority off, enter a saved eval run ID in **Project routing** and pick **Instruction following** or **Tool selection**. It applies to buffered requests with automatic model selection and a matching task. Explicit models and streams follow the saved order.

Multi-LLM compares the first eligible deployment with the best-scoring eligible alternative from the train split. Both need at least 30 train and 30 holdout samples per task class, from a run under 30 days old. To be promoted, the alternative needs a higher holdout pass rate, p90 latency at or below the baseline, and a completion rate at or above the baseline and 90%. If any of that is missing or fails, the saved order stands.

To preview a promotion for an ordered list of deployment IDs:

```sh
node --env-file=.env scripts/quality-routing-report.mjs "$RUN_ID" instruction_following \
  groq:openai/gpt-oss-20b groq:openai/gpt-oss-120b
```

### Chat timeouts

- An attempt gets **6 seconds** to produce its first visible text. With workspace routing and fallback on, a slow attempt is cancelled and retried elsewhere, and chat tells you when it switches.
- Chat allows up to **three attempts** or **20 seconds** before first text. A model you picked explicitly isn't swapped out on timeout.
- Once text is flowing, **15 seconds** of silence ends the stream. You can copy or continue the partial answer.
- With timed fallback on, a model that hits two first-text timeouts in five minutes is skipped.
- Product requests have a **180-second** deadline and their own fallback route. The 6/15/20-second timers are chat-only.

### Fastest models

**Providers → Fastest models** (also linked from Provider health) ranks models over the last **24 hours**, split by traffic type:

| Traffic type | Latency used |
| --- | --- |
| Console chat | Time to first visible text |
| Product API streaming | Time to first visible text |
| Product API complete | Full attempt duration |

A model needs at least **10 attempts**, **9 successful latency samples** and a **90% completion rate** to be ranked. Ranking is by p90 latency. The view also shows median latency, attempts, completion rate and last attempt. Skips and client cancellations are excluded, and real provider failures (including timeouts with no latency sample) lower the completion rate. Older product attempts without a recorded response type are left out.

Speed priority is opt-in, under **Workspace routing** for chat and separately in each product's **Project routing**. Roughly one in ten eligible requests starts with a less-sampled model so new ones can build up data. It's a normal request with the usual fallback.

## API reference

The [JavaScript](sdk/javascript/README.md) and [Python](sdk/python/README.md) SDKs cover chat, models and conversations, and both can be built and installed locally.

### First request

Set `MULTI_LLM_API_KEY` to the full key from the product's **API keys** panel, then:

```sh
curl -sS -i http://localhost:3000/v1/chat/completions \
  -H "Authorization: Bearer ${MULTI_LLM_API_KEY}" \
  -H "Content-Type: application/json" \
  --data '{"model":"auto","messages":[{"role":"user","content":"Name three ways to reduce API latency."}],"max_tokens":128}'
```

You should get HTTP 200 and an `X-Request-Id` header. The reply is in `choices[0].message.content`, `provider` and `model` say who served it, and `usage` has token counts. Paste the request ID into **Audit log** to see the record.

The OpenAI Python SDK works too (`pip install openai`):

```python
import os
from openai import OpenAI

client = OpenAI(
    base_url="http://localhost:3000/v1",
    api_key=os.environ["MULTI_LLM_API_KEY"],
)
result = client.chat.completions.create(
    model="auto",
    messages=[{"role": "user", "content": "Explain provider fallback."}],
    max_tokens=128,
)
print(result.choices[0].message.content)
```

### Discover models

With the same key, `GET /v1/models` returns an ordered list and `GET /v1/models/{id}` returns one model. The list follows the product's routes (or the inherited workspace policy) and shows what's permitted. Whether a model is actually available is decided at request time by credentials, cooldowns and health.

Pass the returned `id` as `model`. When calling over plain HTTP, URL-encode the ID as one path segment. Unencoded slashes also work, because the official Python SDK sends them.

```sh
curl -sS http://localhost:3000/v1/models \
  -H "Authorization: Bearer ${MULTI_LLM_API_KEY}"
curl -sS 'http://localhost:3000/v1/models/groq%3Aopenai%2Fgpt-oss-20b' \
  -H "Authorization: Bearer ${MULTI_LLM_API_KEY}"
```

A model object has `id`, `object`, `created` (0 if unknown) and `owned_by` (the provider ID). A Multi-LLM extension adds the capability catalog version and verified capabilities, and a null capability record means only legacy assumptions apply. An ID outside the product's policy gets 404, and a missing, invalid, expired or revoked key gets 401.

### Request contract

`POST /v1/chat/completions` takes JSON up to **64 KiB** (image requests have [their own limits](#image-input)), with `Authorization: Bearer <product-key>`.

| Field | Required | Notes |
| --- | --- | --- |
| `messages` | Yes | At least one `user` message. Groq GPT-OSS 20B/120B and Gemini 3.1 Flash-Lite accept `system`, `developer`, `user` and `assistant` history, with text or an array of text parts. Gemini also takes inline images in user messages. Other deployments take a single user message. |
| `model` | No | Leave it out or use `auto`. The legacy `gemma-4-e2b` alias also follows product policy. To target one model, pass `provider:model` (like `groq:openai/gpt-oss-20b`) or a bare model ID. |
| `max_tokens` | No | Legacy alias, minimum 32. The upper limit depends on the deployment. |
| `max_completion_tokens` | No | Preferred. Minimum 1 (32 on the Gemma Space). Use only one of the two token fields. The default is 256. |
| `n` | No | Only `1`. |
| `response_format` | No | Text by default. Eligible buffered requests also allow `json_object` and `json_schema`. |
| `stream` | No | Default `false`. `true` gives server-sent events. |
| `stream_options` | No | With `stream: true`, `include_usage` of `true` adds a final usage chunk and `false` removes it. Leaving `stream_options` out keeps the legacy final usage chunk. |

Always send the full history in `messages`, for both buffered and streamed requests. Add an eligible model to the product route to use multi-turn chat.

Groq GPT-OSS 20B and 120B have a 65,536-token output ceiling and a 131,072-token context window, and the gateway checks a conservative input estimate plus the requested output against it. Other deployments keep the 1,024-token ceiling. Auto routing skips incompatible deployments, fallback included. Project budgets count the input estimate plus the full requested output. ([Groq model limits](https://console.groq.com/docs/models))

Unknown fields, ambiguous token fields and unsupported route requirements return HTTP 400, and field errors include `error.param`.

### Image input

Gemini 3.1 Flash-Lite takes ordered `text` and `image_url` parts in stateless user messages and returns text, buffered or streamed. Use a canonical base64 data URL for PNG or JPEG, and leave the detail hint out or set it to `auto`.

```json
{
  "model": "gemini:gemini-3.1-flash-lite",
  "messages": [{
    "role": "user",
    "content": [
      { "type": "text", "text": "What color is shown?" },
      { "type": "image_url", "image_url": { "url": "data:image/png;base64,<encoded-image>" } }
    ]
  }]
}
```

Limits: four images, 1 MiB of decoded image data in total, four million pixels in total, 32 content parts, and 4,096 pixels per side. The whole JSON body can be 1.5 MiB, with 64 KiB for everything outside the image URLs. Animated PNGs and remote URLs are rejected. Image requests skip the semantic cache and stay out of audit, and the gateway reserves estimated image tokens for admission. ([Gemini OpenAI compatibility](https://ai.google.dev/gemini-api/docs/openai))

### Structured JSON

Groq GPT-OSS 20B and 120B support `response_format: { "type": "json_object" }`. Mention JSON in your instructions when you use it. For schema validation use `{ "type": "json_schema", "json_schema": { "name": "...", "schema": {...}, "strict": true } }`, and Multi-LLM validates the output before returning it in `choices[0].message.content`. JSON formats need a buffered request with no tools, and an explicit `{ "type": "text" }` keeps the default.

The schema root must be an object. Supported: object properties, required fields, boolean `additionalProperties`, arrays with `items`, scalar types and enums, and nested `anyOf`. Strict mode needs every property listed and `additionalProperties: false` on each object. A schema can be up to 16 KiB, eight levels deep and 128 nodes. References and other keywords are rejected before dispatch.

Bad provider output returns HTTP 502 with `invalid_structured_output`. Refusals use `structured_output_refused` and truncated output uses `structured_output_truncated`. ([Groq Structured Outputs](https://console.groq.com/docs/structured-outputs))

### Function calling

Chat requests on Groq GPT-OSS 20B and 120B accept function definitions in `tools`. `tool_choice` can be `auto`, `none`, `required` or a specific function. Each response requests at most one call, and `parallel_tool_calls: false` makes that explicit. Strict function schemas aren't supported. When streaming, collect `delta.tool_calls` by index and wait for the `tool_calls` finish reason and `[DONE]` before using the arguments. If a stream is interrupted you get an error and it closes.

The assistant returns `tool_calls` with an ID, function name and JSON-encoded arguments. Validate those arguments in your app before running anything. Then send the assistant message plus a `tool` message with the string result and the matching `tool_call_id`. Every requested ID needs exactly one result.

The legacy `functions` and `function_call` fields map to single function calls internally. Legacy requests get an assistant `function_call` back, and you reply with role `function` and the function name. Stick to the legacy fields for that exchange.

### Conversations

`POST /v1/multi-llm/conversations` with a product key and an empty body (or `{}`) returns HTTP 201 with the conversation `id`, `revision` (starting at 0), and `created_at`, `updated_at` and `expires_at`. Conversations start empty and expire 30 days after creation. Use the same product key for all of these routes.

| Method | Path | Result |
| --- | --- | --- |
| GET | `/v1/multi-llm/conversations/{id}` | Metadata, including the current revision. |
| GET | `/v1/multi-llm/conversations/{id}/messages` | Messages in order, with `position`, `message` and `created_at`. |
| DELETE | `/v1/multi-llm/conversations/{id}` | HTTP 204. Also deletes messages and turn records. |

The messages route takes `limit` from 1 to 100 (default 50). When `has_more` is true, pass `next_cursor` as `after` on the next call. Positions and cursors are decimal strings so PostgreSQL bigints don't lose precision. Missing, expired or other projects' conversations get 404.

#### Submitting a turn

`POST /v1/multi-llm/conversations/{id}/turns` needs a product key and an `Idempotency-Key` header. The body has `expected_revision` and either one `user` message in `message` or tool messages in `tool_results`. Optional fields are `model`, the output allowance, `tools`, `tool_choice` and `parallel_tool_calls`.

```json
{
  "expected_revision": 0,
  "message": { "role": "user", "content": "My name is Ada." },
  "max_completion_tokens": 512
}
```

A successful response has `conversation_id`, the new `revision`, and the Chat Completions object in `completion`. Multi-LLM sends the stored history along with your new input and commits both the input and the reply together. If the assistant asks for tools, send one result per pending call ID in the next turn. Use a model that supports ordered history for follow-ups. Each good turn resets the 30-day expiry.

To retry, reuse the same key and revision, which replays a committed result or retries a failed attempt. For a new turn, use a new key and the latest revision. Conflicting payloads, stale revisions and competing in-progress turns return HTTP 409. Turns are never streamed.

Expired records are inaccessible right away but stay in the database until purged. Clean up with `node --env-file=.env scripts/purge-conversations.mjs 100` from `console/`. It prints how many it deleted and takes a batch size from 1 to 1,000, so it's a good fit for a scheduled job.

### Agent runs

`POST /v1/multi-llm/runs` needs a product key and an `Idempotency-Key`, and returns HTTP 202 with the run ID. The same key and input returns the same ID, and changing the input under that key gives 409.

```json
{
  "prompt": "Uppercase Ada, then count the characters.",
  "tools": ["uppercase", "count_characters"],
  "max_steps": 4,
  "max_tokens": 4096,
  "timeout_ms": 60000,
  "tool_timeout_ms": 1000
}
```

The worker uses the project's authorized model routes and only runs named built-in text tools and MCP tools approved for the workspace. Each model attempt reserves its estimated input and output from the run's token budget. The wall-time deadline starts when the run is queued. If a worker dies after starting a tool without recording completion, the reclaimed run fails instead of repeating the tool.

From `console/`, run one queued job with `node --env-file=.env scripts/agent-worker.mjs`, or add `--watch` to keep going.

| Method | Path | Result |
| --- | --- | --- |
| GET | `/v1/multi-llm/runs/{id}` | State, deadlines, model step count, reserved tokens, and any result or error code. |
| GET | `/v1/multi-llm/runs/{id}/events?after=0&limit=50` | Ordered events and a cursor for the next page. |
| POST | `/v1/multi-llm/runs/{id}/cancel` | The resulting status. Repeating it returns the same terminal state. |

Use a key from the same project. Event sequence numbers and `next_cursor` are decimal strings. When polling, keep passing `next_cursor` as `after` even if `has_more` is false. Missing runs and other projects' runs return 404. Cancelling blocks late worker writes immediately, and a worker with a request in flight aborts it at its next lease heartbeat.

### Read-only MCP tools

An operator can register a Streamable HTTP MCP server for a workspace. Set `MCP_ALLOWED_HOSTS` (comma-separated exact hostnames) on the worker and the configuration environment, and use a scoped, read-only bearer credential. Multi-LLM exposes tools using the names and schemas the operator approved and uses the server's tool list to confirm they exist. A server's own annotations never approve a tool.

```json
{
  "slug": "docs",
  "endpoint": "https://mcp.example.com/mcp",
  "tools": {
    "lookup": {
      "remote_name": "lookup_document",
      "description": "Find an approved reference by title.",
      "read_only": true,
      "parameters": {
        "type": "object",
        "properties": { "title": { "type": "string" } },
        "required": ["title"],
        "additionalProperties": false
      }
    }
  }
}
```

Pass the token as `MCP_CONNECTION_TOKEN` and run `node --env-file=.env scripts/configure-mcp.mjs <workspace-id> <config.json>` from `console/`. The token is encrypted for that workspace and connection. Add `mcp_docs__lookup` to a run's `tools` list to enable this example, and set a tool timeout long enough to cover initialization, discovery and the call.

Multi-LLM speaks MCP `2025-06-18` over HTTPS with JSON or SSE responses. It rejects redirects and private or reserved IPv4 destinations, pins the permitted DNS address for the connection, and accepts bounded text results. Ambiguous calls fail the run and aren't replayed. ([MCP Streamable HTTP](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports))

### Semantic cache

Turn on **Semantic cache** in a product's settings. Multi-LLM can then reuse successful buffered text responses for a single user message, with optional system or developer instructions. It recognizes common polite prefixes on a small set of task verbs, then compares the task text and lexical similarity. Any change to the task arguments, instructions, output allowance, deployment or routing config is a miss.

Send `Cache-Control: no-store` or `private` to skip cache reads and writes. Streams, tools, JSON formats, conversation turns and agent runs always bypass it. A hit still goes through project admission and returns `X-Multi-LLM-Cache: HIT`, `usage.cache_hit: true` and zero upstream tokens.

Entries last 15 minutes. **Clear cached responses** on the product page deletes its entries, and `node --env-file=.env scripts/purge-semantic-cache.mjs` (from `console/`) removes up to 500 expired rows across projects.

### Responses

- `id` starts with `chatcmpl-`. The `X-Request-Id` header is the raw request UUID.
- `object` is `chat.completion` and `created` is a Unix timestamp in seconds.
- `choices[0]` has `index`, `message.role`, `message.content` and a normalized `finish_reason`.
- `model` and `provider` name the route that answered.
- `usage` has `prompt_tokens`, `completion_tokens`, `total_tokens` and an `estimated` flag.

### Streaming

Use `curl -N` to see events as they arrive:

```sh
curl -sS -N -i http://localhost:3000/v1/chat/completions \
  -H "Authorization: Bearer ${MULTI_LLM_API_KEY}" \
  -H "Content-Type: application/json" \
  --data '{"stream":true,"messages":[{"role":"user","content":"Explain rate limits in two sentences."}]}'
```

A good stream is `text/event-stream`, one `data:` frame per message:

1. A role chunk opens the response.
2. Content chunks carry text in `choices[0].delta.content`. Append them as they come.
3. The finish chunk sets `finish_reason`. If usage is on, a last chunk has an empty `choices` array, and `include_usage: true` also adds `usage: null` to the earlier chunks.
4. `data: [DONE]` means it worked.

Failures before the stream opens come back as a normal JSON error with an HTTP status. A failure mid-stream sends an error frame and closes. Treat an error frame, or a stream that closes without `[DONE]`, as incomplete. `X-Request-Id` ties either kind to the audit log. The original buffered Gemma endpoint sends its whole reply as one piece, and the [Space section](#hugging-face-space) covers native streaming.

### Errors and retries

Errors look like `{"error":{"message":"…","type":"…","param":null,"code":null}}`, both for preflight JSON errors and mid-stream error frames. Field validation fills in `param` and project limits fill in `code`.

| Status | Meaning |
| --- | --- |
| 400 | Bad JSON or request fields. See the [request contract](#request-contract). |
| 401 | Key missing, invalid, expired or revoked. |
| 413 | Body too large. |
| 415 | Send `application/json`. |
| 429 | Project limit hit. Check `error.code` and `Retry-After`. |
| 502 | Upstream request, connection or response error. Look at the audit attempts. |
| 503 | No capacity, credentials, quota or eligible models. |
| 504 | Gateway timeout. The request ID shows which provider was tried. |

A client that disconnects can show up as 499 in the audit log, though the response may already be gone.

| Project limit code | What to do |
| --- | --- |
| `project_rate_limit` | Sends `Retry-After: 60`. |
| `project_concurrency_limit` | Sends `Retry-After: 1`. |
| `project_token_budget` | Lower the output allowance, raise the budget, or wait for the UTC reset. If active reservations are the only blocker, `Retry-After: 1`. |

## Inference workers

Apply migration 24 and set `INFERENCE_QUEUE_ENABLED=1` on the gateway. On each worker host, run this from `console/` with the gateway's PostgreSQL connection and `PROVIDER_CREDENTIALS_KEY`. Workers claim jobs straight from the private database, and leaving out `--watch` processes at most one job.

```sh
node --env-file=.env scripts/inference-worker.mjs --watch
```

To queue a buffered text request, send `X-Multi-LLM-Queue: 1` on `POST /v1/chat/completions`. The call still waits for the normal completion response. Streams, image requests and anything with `Cache-Control: private` or `no-store` can't be queued. The queue keeps the normalized request only while the job is active, clears it when the job finishes, and clears the result once delivered. Workers delete finished rows after an hour, and provider credentials are loaded in the worker for that job's workspace.

The 180-second budget covers queueing and recovery. Workers renew a 10-second lease while inference runs. An interrupted job can be reclaimed up to three claims in total, so an upstream request can run more than once. A client disconnect cancels outstanding work. The `inference_queue_metrics` view shows queue depth and oldest queued age per workspace and project when there's backlog to claim, and call records track initial queue delay and the final worker attempt separately from end-to-end time.

## Audit log and metrics

**Audit log** shows console chat and product API requests together. Filter by source, or paste a raw request UUID from `X-Request-Id`, and click a request ID for the detail page.

| View | What's recorded |
| --- | --- |
| Audit list | UTC start time, source, product and key prefix, provider and model, outcome, total duration, token counts. |
| Request detail | Attempts in order, skipped providers, time to first text, attempt duration, failure or timeout reasons. Requests that fail validation or admission can have zero attempts. |
| Provider health | Rolling 24-hour attempts, success rate, p95 latency, rate-limit counts and fallback rate by provider and model. Fallback rate is the share of that row's successes that came after an earlier route entry. |
| Fastest models | Median and p90 latency, attempts, completion rate and last attempt by traffic type. The [ranking rules](#fastest-models) decide who qualifies. |
| Overview and product usage | Lifetime totals and seven days of activity. The overview adds provider traffic, and product limits show successful usage this UTC month. |

Token counts are what the provider reports when available (including Gemma's metered endpoint, if enabled). Otherwise Multi-LLM estimates about one token per four Unicode code points of input and output, and flags the numbers as estimated. If the server stops mid-request, the audit entry can stay unfinished.

## Architecture

```text
Browser admin session ──> Console pages and chat ───────┐
                                                       ├─> Inference gateway ─> Upstream provider
Application bearer key ─> /v1/chat/completions ─────────┘          │
                                                                 └─> PostgreSQL
```

| Part | What it does |
| --- | --- |
| [`console/app/`](console/app/) | Next.js App Router pages, sign-in, the product API, provider setup and the chat stream. |
| [`console/proxy.js`](console/proxy.js) | Guards console routes with the admin session. Bearer-key endpoints do their own auth. |
| [`console/lib/`](console/lib/) | Provider adapters, routing and timeouts, project admission, sessions, credentials and telemetry queries. |
| [`console/db/`](console/db/) | PostgreSQL schema and numbered upgrades. |
| [`console/scripts/`](console/scripts/) | Workers, evals, MCP setup, cleanup commands and provider maintenance. |
| [`app.py`](app.py) | Standalone Gradio app and Gemma endpoints for Hugging Face ZeroGPU. |

PostgreSQL holds products, API key digests and lifecycle data, settings, encrypted provider credentials, cooldowns, sessions, and request and attempt records. The audit tables hold timing and usage but never prompt or answer text. Chat history stays in the browser, and prompts go to whichever provider routing picks, under that provider's own data terms. Conversations, agent runs, cache entries and queued jobs do store content, under the retention and cleanup rules described above.

### Workspace isolation

The product key decides the workspace and project for each API request. Routing settings, provider credentials, cooldowns and audit records are scoped by workspace. Stored conversations, agent runs and inference jobs also check project ownership. Cache entries are split by workspace and project, and MCP connections are shared within their workspace.

Existing deployments are moved into the default workspace by migrations 19 and 20, and the built-in admin works in that workspace. There's no workspace switching or self-service sign-up yet.

## Configuration and operations

### Environment variables

| Variable | Where | Purpose |
| --- | --- | --- |
| `POSTGRES_PASSWORD` | `console/.env` | Initial PostgreSQL password. Must match the one in `DATABASE_URL`. |
| `POSTGRES_PORT` | `console/.env` | Host port for the local container (default 5433). Update `DATABASE_URL` if you change it. |
| `DATABASE_URL` | `console/.env` | PostgreSQL connection string. Compose uses database `gemma` and user `gemma`. |
| `ADMIN_PASSWORD` | `console/.env` | Password for the `admin` account. |
| `PROVIDER_CREDENTIALS_KEY` | `console/.env` | Exactly 64 hex characters, used to encrypt provider keys. Back it up separately from the database. |
| `INFERENCE_QUEUE_ENABLED` | Gateway environment | `1` accepts the queue opt-in header. Off by default. |
| `MCP_ALLOWED_HOSTS` | Agent worker and MCP config environment | Comma-separated hostnames approved for MCP. |
| `MCP_CONNECTION_TOKEN` | MCP configuration command | Bearer credential for the MCP connection being configured. |
| `SPACE_METERED` | `console/.env` | `true` uses Gemma's `generate_metered` endpoint when native streaming is off. Default false. |
| `SPACE_STREAMING` | `console/.env` | `true` uses `generate_stream` for streaming requests. Default false. |
| `HF_TOKEN` | Hugging Face Space secret | Lets the Space download the Gemma weights. The console's own Hugging Face token is set separately in **Providers**. |
| `MODEL_ID` | Hugging Face Space variable | Model loaded by [`app.py`](app.py). Default `google/gemma-4-E2B-it`. |

### Database migrations

[Compose](console/compose.yaml) sets up a new volume from `schema.sql` and the numbered files in order. Existing volumes need the pending scripts applied by hand, in order and with Next.js stopped. For a database already at migration 22, run this from `console/`:

```sh
docker compose exec -T db psql -v ON_ERROR_STOP=1 -U gemma -d gemma < db/23-mcp-connections.sql
docker compose exec -T db psql -v ON_ERROR_STOP=1 -U gemma -d gemma < db/24-inference-jobs.sql
```

There's no migration ledger, so write down the last migration each deployment has had. Some early migrations restrict provider IDs to what existed at the time, so replaying them on a newer database can fail.

| File | What it adds or changes |
| --- | --- |
| `schema.sql` | Products, API keys and request records. |
| `02-audit.sql` | Audit sources, duration and errors, optional product attribution. |
| `03-providers.sql` | Workspace provider settings, cooldowns, serving route metadata. |
| `04-model-pool.sql` | NVIDIA selection strategies and the shared rotation cursor. |
| `05-inception.sql` | Inception as a provider. |
| `06-project-limits.sql` | Product admission, budgets and reservations. |
| `07-project-routing.sql` | Ordered per-product model policies. |
| `08-operations.sql` | Provider switches, attempt telemetry, key expiry and rotation. |
| `09-chat-timing.sql` | First-text latency and timeout reasons. |
| `10-model-performance.sql` | Traffic categories, cancellation classification, workspace chat priority. |
| `11-project-performance.sql` | Per-product speed priority. |
| `12-provider-credentials.sql` | Encrypted provider credential storage. |
| `13-hosted-providers.sql` | Groq, Cloudflare, OpenRouter, Gemini and the Cloudflare account ID. |
| `14-console-auth.sql` | Admin sessions and sign-in throttling. |
| `15-conversations.sql` | Project-owned conversations, messages and idempotent turns. |
| `16-provider-quota.sql` | Provider quota snapshots and short-lived reservations. |
| `17-quality-evals.sql` | Versioned quality suites, recorded outcomes and per-split scores. |
| `18-project-quality.sql` | Opt-in quality routing for projects. |
| `19-workspaces.sql` | Default workspace, built-in admin membership, ownership for projects, routing and credentials. |
| `20-workspace-isolation.sql` | Scoped routing and credential keys, audit ownership, membership safeguards. |
| `21-agent-runs.sql` | Project-owned agent runs, ordered events and tool checkpoints. |
| `22-semantic-cache.sql` | Opt-in project cache entries and hit counts. |
| `23-mcp-connections.sql` | Workspace MCP destinations, encrypted credentials, approved tool definitions. |
| `24-inference-jobs.sql` | Private inference queue, lease state and timing metrics. |

### Importing old provider keys

If you set up before keys moved into the database, keep the old `HF_TOKEN`, `NVIDIA_API_KEY` or `INCEPTION_API_KEY` values handy and set `PROVIDER_CREDENTIALS_KEY` first. Then, from `console/`:

```sh
node --env-file=.env scripts/import-provider-keys.mjs
```

It adds any missing entries, verifies the encrypted copies, and aborts if a stored key differs from the one in your environment. From then on, routing reads keys from PostgreSQL. Use **Test connection** in Providers to confirm the imported keys work.

### Refreshing the NVIDIA catalog

Save and verify an NVIDIA key in **Providers**, then from `console/`:

```sh
node --env-file=.env scripts/sync-nvidia-catalog.mjs
```

It reads the encrypted NVIDIA credential from PostgreSQL and matches NVIDIA Build's free-endpoint catalog and chat labels against hosted API model IDs. Look over the resulting diff to `console/lib/nvidia-catalog.json` before you rebuild.

### Running and backing up

- For production, run `npm run build` then `npm start` from `console/`.
- Serve remote deployments over HTTPS. Make your proxy pass SSE without buffering, forward the public host and scheme, and allow responses longer than 185 seconds.
- Persist PostgreSQL data and test your restores. A backup is useless for provider credentials without the original `PROVIDER_CREDENTIALS_KEY`, so back that up separately.
- Local backup, from `console/`:

  ```sh
  docker compose exec -T db pg_dump -U gemma -d gemma --format=custom > multi-llm.dump
  ```

- `docker compose stop` stops the database but keeps the volume. Bring it back with `docker compose up -d --wait`.
- `npm run build` checks that the console builds. The [first request](#first-request) and the [streaming example](#streaming) check that a product route works.

### Tests

You need Docker running and Node.js 22.15+ on the 22.x line (or 23.5+). From the repo root, this runs the roadmap suite and a production build. The tests use throwaway PostgreSQL and stub providers.

```sh
npm --prefix console run test:roadmap
npm --prefix console run build
```

## Hugging Face Space

The Space is a separate Gradio app that loads `google/gemma-4-E2B-it` by default. The front matter at the top of this README sets its Gradio version, Python version and entry point. The console talks to the Space named in [`provider-config.js`](console/lib/provider-config.js), currently `AishwaryGathe/gemma4-api`. If you deploy it under another Hugging Face account, change `spaceId` there, plus the URLs in [`test_api.sh`](test_api.sh) and the examples below.

1. Enable ZeroGPU in the Space settings and add a Space secret named `HF_TOKEN` that can read the model weights.
2. Deploy [`app.py`](app.py) and [`requirements.txt`](requirements.txt) to the Space. Set the optional `MODEL_ID` variable to load a different model.
3. Save a token with access to the Space in the console under **Providers → Hugging Face**.
4. For measured usage or native streaming, deploy the matching endpoints before turning on `SPACE_METERED` or `SPACE_STREAMING`, and restart Next.js after changing the flags.

| Gradio endpoint | Returns |
| --- | --- |
| `/generate` | The response text. |
| `/generate_metered` | The response text plus input and output token counts. |
| `/generate_stream` | Progress events with cumulative text, then the final text and token counts. Multi-LLM turns the cumulative text into incremental chunks. |

To call the Space directly, export a token with access to it as `HF_TOKEN`, submit a Gradio job and read the SSE result (this uses `jq`):

```sh
space_url=https://aishwarygathe-gemma4-api.hf.space
event_id=$(curl -fsS "${space_url}/gradio_api/call/generate" \
  -H "Authorization: Bearer ${HF_TOKEN}" \
  -H "Content-Type: application/json" \
  --data '{"data":["Explain inference in one sentence.",128]}' | jq -er '.event_id')
curl -fsS -N "${space_url}/gradio_api/call/generate/${event_id}" \
  -H "Authorization: Bearer ${HF_TOKEN}"
```

Or from Python with `gradio_client`:

```python
import os
from gradio_client import Client

space = Client("AishwaryGathe/gemma4-api", token=os.environ["HF_TOKEN"])
print(space.predict("Explain inference in one sentence.", 128, api_name="/generate"))
```

[`test_api.sh`](test_api.sh) is a quick smoke test against the Space directly. It uses `HF_TOKEN`, or the macOS Git credential helper if it's there.

## Troubleshooting

| Symptom | Check this |
| --- | --- |
| PostgreSQL connection refused | Start Docker, run `docker compose up -d --wait`, and check the port in `DATABASE_URL`. |
| Startup fails with a missing relation or column | Apply the [pending migrations](#database-migrations) in order. Fresh-volume setup only runs when PostgreSQL creates its data directory. |
| Admin sign-in bounces back to the login page | Check the username, `ADMIN_PASSWORD` and the database, and wait out the five-minute window if you're throttled. On a remote host, use HTTPS and make sure the proxy forwards the public scheme and host. |
| Provider shows a missing or unreadable key | Use **Verify and save** if it's missing. If keys broke after a restore, put back the original `PROVIDER_CREDENTIALS_KEY` or enter new keys. |
| Connection check fails | Check token scope, account and quota. Cloudflare also needs the account ID that matches its token. |
| Hugging Face check fails with a 404 | Make sure the Space named by `spaceId` in [`provider-config.js`](console/lib/provider-config.js) exists, is running, and is readable by the saved token. |
| A different model answered than expected | Search the audit log by request ID. Check project inheritance, speed priority, credential and disabled status, cooldowns and attempt reasons. |
| Project API returns 429 | Read the [error code](#errors-and-retries) and check the product's rate, concurrency or monthly token setting. |
| Chat keeps switching away from a model | Check first-text times and timeout reasons. The 6-second limit applies to workspace chat with fallback, and buffered endpoints only produce first text once finished. |
| SSE output arrives all at once or stops early | Look at proxy buffering and timeouts, confirm the provider supports native streaming, and check the audit outcome. |
| A model sits under **Collecting data** | Use the matching traffic tab and wait for enough successful samples in the 24-hour window. |

## Author

Built and maintained by [Aishwary Gathe](https://github.com/AishwaryGathe).
