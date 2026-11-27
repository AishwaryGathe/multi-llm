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

# Infero

Infero is a self-hosted AI inference gateway. Applications send text or supported inline images through one API. Infero authenticates each request, enforces the product's limits, chooses an eligible model, and records the outcome. The admin console manages providers, product keys, routing policies, usage, and performance.

The repository also hosts a Gradio application for Gemma 4 on Hugging Face ZeroGPU. Infero runs from [`console/`](console/) and can call that Space as one of its upstream providers.

## Contents

- [Feature coverage](#feature-coverage)
- [Get started](#get-started)
- [Console walkthrough](#console-walkthrough)
- [Provider setup and credentials](#provider-setup-and-credentials)
- [Product policies, limits, and keys](#product-policies-limits-and-keys)
- [Routing, fallback, and speed priority](#routing-fallback-and-speed-priority)
- [Product API reference](#product-api-reference)
- [Distributed inference workers](#distributed-inference-workers)
- [Audit log and performance metrics](#audit-log-and-performance-metrics)
- [Architecture and data](#architecture-and-data)
- [Configuration and operations](#configuration-and-operations)
- [Hugging Face Space](#hugging-face-space)
- [Troubleshooting](#troubleshooting)
- [Author](#author)

## Feature coverage

All 24 tasks in the [implementation roadmap](docs/plan/PROGRESS.md) are complete. The roadmap covers the features below. Compatibility is scoped to the documented OpenAI-style Chat Completions and Models endpoints. Infero's durable conversations and agent runs use Infero-specific endpoints.

| Feature | Available scope |
| --- | --- |
| OpenAI API compatibility | [Chat Completions and model discovery](#product-api-reference), including buffered responses, SSE, usage, and error envelopes. Supported Groq models allow up to 65,536 output tokens. |
| Multi-turn conversation API | [Client-supplied history](#request-contract) for buffered and streamed requests on eligible models. [Durable conversations](#store-and-retrieve-conversations) support stored history and buffered turns. |
| JavaScript and Python SDKs | Locally installable [JavaScript](sdk/javascript/README.md) and [Python](sdk/python/README.md) packages for chat, models, and conversations. |
| Tool and function calling | [Buffered and streamed function calls and tool results](#call-client-side-functions) on supported Groq deployments. |
| Capability-based model selection | [Model discovery](#discover-models) exposes verified capabilities. Routing filters by request features, context, and output allowance. |
| Provider quota intelligence | [Credential- and model-scoped Groq quota tracking](#how-a-request-is-routed), with cooldown-based handling for other providers. |
| Quality-aware routing | [Offline evaluations and holdout-gated routing](#quality-aware-routing) for matching buffered requests under configured project policies. |
| Structured JSON outputs | [JSON object and JSON Schema modes](#request-structured-json) on supported Groq deployments. |
| Agent harness | [Durable agent runs](#queue-an-agent-run) with bounded execution, checkpoints, event replay, and cancellation. |
| Semantic caching | [Opt-in project cache](#cache-eligible-text-responses) for eligible buffered text requests. |
| Multimodal input | [Inline PNG and JPEG images](#send-inline-images) on Gemini 3.1 Flash-Lite. |
| MCP integration | [Workspace-scoped, operator-approved read-only tools](#configure-read-only-mcp-tools) for agent runs over Streamable HTTP. |
| Multi-tenant workspaces | [Workspace and project isolation](#workspace-isolation) for product API requests and stored resources. |
| Distributed inference workers | [Opt-in PostgreSQL queue](#distributed-inference-workers) for buffered text completions with worker recovery and separate queue timing. |

## Get started

You need Node.js 22 or later, npm, Docker with Compose, and credentials for at least one supported inference provider.

1. From the repository root, prepare the console environment.

   ```sh
   cd console
   cp .env.example .env
   ```

   Set `POSTGRES_PASSWORD` to a random hex string and put that same value in `DATABASE_URL`. Set a separate `ADMIN_PASSWORD`. Run `openssl rand -hex 32` and put the result in `PROVIDER_CREDENTIALS_KEY`. See [Configuration and operations](#configuration-and-operations) for all variables.

2. Start PostgreSQL and the console.

   ```sh
   docker compose up -d --wait
   npm ci
   npm run dev
   ```

   Open [Infero sign-in](http://localhost:3000/login) and enter `admin` with the password you set. A new database initializes automatically. For an existing volume, apply its pending [migrations](#database-migrations) before starting Infero.

3. Send the first request.

   - Open **Providers**, expand the provider you want, and select **Verify and save** after entering its key. Select that service as the **Primary provider** under **Workspace routing** and save.
   - Open **Chat**, keep **Workspace routing** selected, and send a message. The reply shows the serving model.
   - For the product API, create a product under **Products**, issue a key, and run the [first API request](#first-api-request). Use its `X-Request-Id` to inspect the request in **Audit log**.

## Console walkthrough

| Page | What to do there |
| --- | --- |
| `/login` | Sign in to the workspace with the admin account. |
| `/` | Review lifetime request and token totals, seven days of request activity and provider traffic, and recent products. |
| `/products` | List existing products or create one. |
| `/products/<id>` | Configure a product's routing and limits, manage keys, and review its usage and activity. |
| `/chat` | Test workspace routing or pick a provider and model directly. |
| `/providers` | Connect providers, test credentials, choose a primary provider, and configure fallback and model selection. |
| `/providers/health` | Disable or enable providers and review 24-hour attempt metrics. |
| `/providers/health/models` | Compare model speed and reliability separately by request type. |
| `/audit` | Browse requests, filter by source, or search for a request ID. |
| `/audit/<id>` | Inspect the request and the providers and models tried in order. |
| `/api-doc` | Use the client integration example and check API behavior from the console. |

### Sign-in and sign-out

Infero uses a single workspace admin account, `admin`, with `ADMIN_PASSWORD` from the server environment. A visit to a protected page redirects to sign-in and returns to the original local page after authentication. Sign-in allows ten attempts per five-minute window across the workspace. A successful sign-in clears the window. Sign-in and sign-out use same-origin POST requests.

The browser receives a 12-hour HTTP-only session cookie with `SameSite=Lax`. The cookie is Secure on HTTPS and on non-loopback hosts. PostgreSQL stores a digest of the session token and its expiry. **Sign out** revokes the active session and clears its cookie. Changing the admin password and restarting Infero invalidates older sessions. Product API clients authenticate independently with bearer keys.

### Console chat

- **Workspace routing** applies the saved provider order, fallback, and optional speed priority. Selecting a provider directly restricts routing to it. Selecting a model explicitly pins the request to that model.
- Use **New chat** for a new conversation, **History** to reopen one, and **Copy** to copy an answer. Conversations are saved in the current browser's local storage. Sign-out ends the server session. To remove chat history from a shared browser, clear the site's browser data.
- Infero sends the conversation to the selected upstream as a text prompt. The chat request body is capped at 128 KiB, and the composed prompt is capped at 64,000 bytes. Chat requests set an output allowance of 1,024 tokens.
- **Continue response** sends the conversation and asks the model to resume the last answer. When a stream fails after sending text, the console keeps the partial reply and displays the error. When an attempt fails before text arrives, the console restores the message so you can retry.
- Console chat has its own [latency rules](#console-chat-timeouts). Product rate limits, concurrency limits, and token budgets are enforced on product API requests.

## Provider setup and credentials

Open **Providers → Provider connections**. Expand a provider, enter the required values, and click **Verify and save**. Infero checks the supplied credentials before replacing the stored key. If the check fails, the stored key remains available. **Test connection** checks the stored key and updates the last-verified timestamp on success.

| Provider | Models included | Setup and connection check |
| --- | --- | --- |
| **Hugging Face** | `gemma-4-e2b` via the configured ZeroGPU Space | Enter a Hugging Face token. The check verifies the account token and read access to the Space. |
| **NVIDIA** | Eligible text-chat models from the bundled catalog | Enter a hosted inference API key. The check requests a short completion from `nvidia/nemotron-3.5-bolt-e4b`. |
| **Inception** | `mercury-3` | Enter an Inception API key. The check requests a short Mercury completion. |
| **Groq** | `openai/gpt-oss-20b`, `openai/gpt-oss-120b` | Enter a Groq API key. GPT-OSS 20B is first in the provider's model list. |
| **Cloudflare Workers AI** | `@cf/meta/llama-3.1-8b-instruct`, `@cf/google/gemma-4-26b-a4b-it` | Enter a 32-character Cloudflare account ID and an API token with Workers AI access. |
| **OpenRouter** | `google/gemma-4-26b-a4b-it:free`, `nvidia/nemotron-3.5-lightning:free` | Enter an OpenRouter key. Infero uses explicit free model IDs so metrics are attributed to the configured models. |
| **Google Gemini** | `gemini-3.1-flash-lite` | Enter a Gemini API key. Google publishes separate free-tier pricing and data-use terms. [Pricing and terms](https://ai.google.dev/gemini-api/docs/pricing) |

The console ships with these [provider definitions](console/lib/provider-config.js) and its [NVIDIA catalog](console/lib/nvidia-catalog.json). The setup UI accepts credentials for these providers. Connection checks have a 15-second timeout. Each hosted check sends a short test prompt, which can use provider quota. Your provider account controls billing, availability, and usage limits.

Inception says the Mercury API is available through December 28, 2026. Review any routes that rely on Mercury as their only model. [Mercury API wind-down](https://docs.inceptionlabs.ai/support/wind-down)

Provider keys are encrypted in PostgreSQL with AES-256-GCM. The console uses `PROVIDER_CREDENTIALS_KEY` to decrypt a key when it needs to make an upstream request. The browser receives configuration and verification status instead of key values. The Cloudflare account ID is stored as provider configuration.

Use **Provider health → Provider availability** to disable a service across workspace chat and product routes. The saved key remains available for testing and for use after you re-enable the service.

### NVIDIA model settings

In **Providers → NVIDIA model settings**, choose one of these strategies and click **Save routing**.

- **Rotate across all models** uses the eligible chat models from the bundled NVIDIA catalog.
- **Rotate across selected models** uses the subset you check. Search is a display filter. Selected models stay selected when you search or switch to **Selected only**.
- **Use a single model** pins workspace NVIDIA attempts to the chosen model.

For rotation, a PostgreSQL cursor picks a different starting model each time routing reaches the eligible NVIDIA pool. An explicit NVIDIA model in a product policy or in a chat request pins that attempt to the selected model. Any compatible model choices from the [bundled catalog](console/lib/nvidia-catalog.json) can be included in a product policy.

## Product policies, limits, and keys

A product is the boundary for application access, model routing, and usage limits. Create one for each application or environment that needs its own policy. Product names can contain 1–80 characters. All keys for one product share the same limits and route.

### Set a product's route

Open the product's **Project routing** panel.

1. Choose **Inherit workspace routing** to use the workspace provider order and NVIDIA settings, or **Use a project model policy** to define an ordered list of allowed models.
2. For a custom policy, add the models you want and move them into order. The first entry is preferred and the rest are tried in order when fallback is eligible. A single entry pins the product to that model.
3. Optionally turn on **Prioritize fast models**. This lets measured speed change the order within the product's eligible route. Streaming and complete responses use separate rankings.
4. Click **Save routing**. The policy applies to subsequent requests for all keys on that product.

### Set limits and a monthly budget

| Setting | Default | How it is enforced |
| --- | --- | --- |
| Requests per minute | 5 | Rolling 60-second window across all keys for the product. Counts requests the gateway admitted. |
| Concurrent requests | 1 | Maximum in-flight requests admitted for the product. Gemma also has a separate gateway-wide one-at-a-time lock. |
| Monthly token budget | Unlimited | Leave the field blank for unlimited usage. The budget resets at the start of each UTC calendar month. |

For a configured budget, Infero reserves approximate input tokens plus the requested output allowance before the provider call. Completed requests count recorded input and output usage. Failed requests release their reservations. Admissions are serialized per product across application processes with a PostgreSQL row lock. An interrupted process can leave a reservation until it ages out after four minutes.

When an upstream reports a higher token count than the gateway reserved, the month can end above the configured budget. Provider billing can also include attempts that never produce a completed result. The console budget tracks Infero's recorded usage.

### Create, rotate, or revoke a key

1. In the product's **API keys** panel, optionally set expiry in days and click **Create API key**. Enter 1–3,650 days or leave the field blank for a key without an expiration date.
2. Copy the full key when it appears. Infero displays it once. PostgreSQL stores its SHA-256 digest and a display prefix. Put the key in your application's server-side secret store.
3. Check **Created**, **Last used**, and **Expires** to see activity. A bearer key can register as used when authenticated successfully even if the request body or inference later fails.
4. To rotate, pick a **1-hour**, **24-hour**, or **7-day** overlap and click **Rotate key**. Copy the replacement and update your client. The old key remains valid until the overlap ends, bounded by its original expiry. The new key keeps the original expiry.
5. Use **Revoke key** to prevent the key from authenticating future requests. Expired and revoked keys return HTTP 401.

## Routing, fallback, and speed priority

### How a request is routed

1. Infero creates an audit record, validates the caller and the input, and checks admission limits for product requests.
2. Infero builds a route from the product policy, the workspace settings, or the explicit chat selection. With workspace fallback enabled, the primary provider is tried first, followed by other providers in workspace order. Providers with missing credentials, disabled status, or active cooldowns are skipped.
3. If speed priority is on, Infero promotes eligible models based on the [Fastest models](#fastest-models) ranking for that traffic type. It keeps the rest of the route available and avoids retrying a promoted model again in the same route.
4. Infero attempts the first eligible model. An explicit quota, rate limit, or recognized availability error can move the request to another eligible model. Authentication and client errors and ambiguous provider failures can terminate the request.
5. Once visible response text has started, Infero keeps that provider for the rest of the stream. A subsequent failure becomes a stream error.
6. Infero records the serving provider and model, timing, outcome, and token usage when available.

Cooldowns can apply to a model or a provider account. When the gateway receives a supported `Retry-After` value, it uses that interval, bounded to between one second and one day. The default is 60 seconds.

For Groq, Infero uses documented request and token quota headers to reserve capacity per configured credential and model before dispatch. Models with insufficient known capacity are skipped and recorded in attempt telemetry as `provider_quota:<dimension>`. Reset, stale, or missing observations leave routing to the existing cooldown policy. Other providers continue to use cooldowns. [Groq rate limits](https://console.groq.com/docs/rate-limits)

### Model quality evaluation

From `console/`, run the offline evaluator against the bundled synthetic fixture.

```sh
node scripts/evaluate-models.mjs test/roadmap/fixtures/quality.json
```

Use the fixture format to supply a versioned suite with distinct train and holdout requests. For each deployment, include one captured outcome per case and record when the evaluation ran. A failed request counts as a sample and receives no pass. Structured correctness compares parsed JSON with the expected value. Instruction following uses case-sensitive exact text or required and forbidden phrases. Tool selection checks the named function and its JSON arguments.

The report keeps splits and task classes separate and includes sample count, passes, completions, score, and p90 latency from completed responses. Append `--persist` and supply `DATABASE_URL` to save a run in the database. Replaying the same capture keeps its original evaluation timestamp. Change the suite version if you change the cases or labels. Persistence stores the outcomes and aggregates without storing prompts or raw responses.

### Quality-aware routing

For a custom project policy with speed priority off, enter a persisted evaluation run ID in **Project routing** and select **Instruction following** or **Tool selection**. Quality routing applies to buffered requests using automatic model selection and a matching task. Explicit models and streamed requests follow the saved order.

Infero compares the first eligible deployment with the highest-scoring eligible alternative from the train split. Both need at least 30 train and 30 holdout samples per task class from a run no more than 30 days old. Promotion requires a higher holdout pass rate, p90 latency at or below baseline, and a completion rate at or above baseline and 90%. If the evidence is missing, stale, or fails the checks, the saved order applies.

From `console/`, use the same promotion check to preview a run against an ordered list of qualified deployment IDs. The report includes holdout quality, p90 latency, and completion-rate deltas.

```sh
node --env-file=.env scripts/quality-routing-report.mjs "$RUN_ID" instruction_following \
  groq:openai/gpt-oss-20b groq:openai/gpt-oss-120b
```

### Console chat timeouts

- An attempt has up to **6 seconds** to produce its first visible text. With workspace routing and automatic fallback, a slow attempt can be cancelled and retried on another eligible model. Chat shows the switch when it moves to a new attempt.
- Chat allows up to **three upstream attempts** or **20 seconds** before first text. An explicitly selected model keeps its selection on a timeout.
- After output begins, **15 seconds** without more visible text ends the stream. Copy or continue the partial answer from chat.
- When timed fallback is enabled, workspace chat skips models that hit two first-text timeouts within the previous five minutes.
- Product requests use the gateway's **180-second inference deadline** and their own eligible fallback route. The chat-specific 6-second, 15-second, and 20-second timers apply to console chat.

### Fastest models

Open **Providers → Fastest models** or use the link in **Provider health**. Rankings use the most recent **24 hours** of attempts and separate three traffic types.

| Traffic type | Latency used to rank |
| --- | --- |
| Console chat | Time to first visible text |
| Product API streaming | Time to first visible text |
| Product API complete | Full provider-attempt duration |

A model needs at least **10 attempts**, **9 successful latency measurements**, and a **90% completion rate** to rank. Rank sorts by p90 latency, the threshold below which roughly 90% of measured successful attempts completed or started streaming. The view also shows median latency, attempts, completion rate, and last attempt. Skips and client cancellations are excluded. Genuine provider failures can lower the completion rate, including timeouts with no latency sample. Older product attempts without a recorded response type are omitted.

Speed priority is opt-in under **Workspace routing** for console chat, and separately under each product's **Project routing** settings. About one in ten eligible requests starts with a less-sampled alternative when multiple candidates are available so newer models can gather measurements. This uses a normal request with the usual fallback rules.

## Product API reference

The [Infero JavaScript SDK](sdk/javascript/README.md) and [Infero Python SDK](sdk/python/README.md) provide typed chat, model, and durable conversation methods. Both can be built and installed locally.

### First API request

Set `INFERO_API_KEY` in your client environment to the full key from the product's **API keys** panel. Then send the following request.

```sh
curl -sS -i http://localhost:3000/v1/chat/completions \
  -H "Authorization: Bearer ${INFERO_API_KEY}" \
  -H "Content-Type: application/json" \
  --data '{"model":"auto","messages":[{"role":"user","content":"Name three ways to reduce API latency."}],"max_tokens":128}'
```

Look for HTTP 200 and an `X-Request-Id` response header. The JSON has `choices[0].message.content` for the reply, `provider` and `model` for the serving adapter and model, and `usage` for token counts. Copy the request ID to **Audit log** to view the matching record.

For server-side Python clients, the OpenAI SDK can send the same request. Install it with `pip install openai` and set the same product key in your environment.

```python
import os
from openai import OpenAI

client = OpenAI(
    base_url="http://localhost:3000/v1",
    api_key=os.environ["INFERO_API_KEY"],
)
result = client.chat.completions.create(
    model="auto",
    messages=[{"role": "user", "content": "Explain provider fallback."}],
    max_tokens=128,
)
print(result.choices[0].message.content)
```

### Discover models

Use the same product Bearer key to call `GET /v1/models` for an ordered list and `GET /v1/models/{id}` for one model. The list follows the product's configured routes or its inherited workspace policy. It describes permitted deployments. Credentials, cooldowns, and provider health determine availability when you submit a completion.

Pass the returned `id` as the chat request's `model`. For direct HTTP retrieval, URL-encode the ID as one path segment. Infero also accepts unencoded slashes from the official Python SDK.

```sh
curl -sS http://localhost:3000/v1/models \
  -H "Authorization: Bearer ${INFERO_API_KEY}"
curl -sS 'http://localhost:3000/v1/models/groq%3Aopenai%2Fgpt-oss-20b' \
  -H "Authorization: Bearer ${INFERO_API_KEY}"
```

Model objects contain `id`, `object`, `created` (0 when no creation timestamp is recorded), and `owned_by` (the serving provider ID). The Infero extension on each model reports the capability catalog version and verified capabilities. A null capability record indicates that only legacy request assumptions apply. Retrieving an ID outside the product's policy returns 404. Requests with missing, invalid, expired, or revoked keys return 401.

### Request contract

**POST** `/v1/chat/completions` accepts text JSON bodies up to **64 KiB**. Inline image requests have separate limits below. Authentication uses `Authorization: Bearer <product-key>`. The request shape uses OpenAI-style chat completions with this set of accepted fields.

| Field | Required | Accepted values |
| --- | --- | --- |
| `messages` | Yes | Ordered messages with at least one `user` message. Groq GPT-OSS 20B, GPT-OSS 120B, and Gemini 3.1 Flash-Lite accept conversation history with `system`, `developer`, `user`, and `assistant` roles. Each message accepts nonempty text or an array of text parts. Gemini also accepts inline images in user messages. Other deployments accept a single user message. |
| `model` | No | Omit it or use `auto`. The legacy `gemma-4-e2b` alias also follows the product policy. To target a permitted deployment, pass its `provider:model` ID (for example, `groq:openai/gpt-oss-20b`) or a bare model ID. |
| `max_tokens` | No | Legacy alias. Minimum 32. The upper limit depends on the deployment. |
| `max_completion_tokens` | No | Preferred allowance. Minimum 1 (32 on the Gemma Space). Use one token field. If both are omitted, the default is 256. |
| `n` | No | Only `1` is supported. |
| `response_format` | No | Text by default. Eligible buffered requests also support `json_object` and `json_schema`. |
| `stream` | No | Boolean, default `false`. Set to `true` for server-sent events. |
| `stream_options` | No | With `stream: true`, set `include_usage` to `true` for a final usage chunk or `false` to omit it. Omitting `stream_options` retains Infero’s legacy final usage chunk. |

Send the conversation history in `messages` on every request. The API uses that history for both complete and streamed responses. Add an eligible model to the product route to use multi-turn chat.

Groq GPT-OSS 20B and 120B have a 65,536-token output ceiling and a 131,072-token context window. The gateway checks a conservative input bound plus the requested output against the context window. Other deployments retain the 1,024-token ceiling. Auto routing skips incompatible deployments, including during fallback. Project budgets apply to the input estimate plus the full requested allowance. [Groq model limits](https://console.groq.com/docs/models)

Unknown fields, ambiguous token fields, and unsupported route requirements return HTTP 400. Field-specific errors include `error.param`.

### Send inline images

Gemini 3.1 Flash-Lite accepts ordered `text` and `image_url` parts in stateless user messages and returns text in either buffered or streamed responses. Use a canonical base64 data URL for PNG or JPEG. Omit the detail hint or set it to `auto`.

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

A request can include up to four images, 1 MiB of total decoded image bytes, four million total pixels, and 32 content parts. Each image dimension is limited to 4,096 pixels. The HTTP JSON envelope is limited to 1.5 MiB, including a 64 KiB limit on the body outside the image URLs. Animated PNG files and remote URLs are rejected. Image input bypasses the semantic cache and stays out of audit. The gateway reserves estimated image tokens for project admission. [Gemini OpenAI compatibility](https://ai.google.dev/gemini-api/docs/openai)

### Request structured JSON

Groq GPT-OSS 20B and 120B support `response_format: { "type": "json_object" }` for a JSON object. Include an instruction mentioning JSON when using this mode. For schema validation, use `{ "type": "json_schema", "json_schema": { "name": "...", "schema": {...}, "strict": true } }`. Infero validates the returned content before returning it in `choices[0].message.content`. JSON formats require a buffered Chat Completions request without tools. Explicit `{ "type": "text" }` keeps the default text behavior.

The schema root must be an object. Infero supports object properties, required fields, boolean `additionalProperties`, arrays with `items`, scalar types and enums, and nested `anyOf`. Strict mode requires every property and `additionalProperties: false` on each object. Formats are limited to 16 KiB, eight schema levels, and 128 schema nodes. References and other schema keywords are rejected before dispatch.

Invalid provider output returns HTTP 502 with `invalid_structured_output`. Refusals use `structured_output_refused`, and truncated output uses `structured_output_truncated`. [Groq Structured Outputs](https://console.groq.com/docs/structured-outputs)

### Call client-side functions

Chat Completions requests on Groq GPT-OSS 20B and 120B accept function definitions in `tools`. Set `tool_choice` to `auto`, `none`, `required`, or a specific declared function. Each response can request one call. Use `parallel_tool_calls: false` for explicit single-call behavior. Strict function schemas are unsupported. In a stream, accumulate `delta.tool_calls` by index and wait for the `tool_calls` finish reason and `[DONE]` before using the arguments. Interrupted streams emit an error and close.

The assistant returns `tool_calls` with a call ID, function name, and JSON-encoded arguments. Validate the arguments in your application before executing the function. Then include the assistant message and a `tool` message containing the string result and matching `tool_call_id` in the next request. Each requested ID must receive exactly one result.

Legacy `functions` and `function_call` map to single modern function calls internally. Legacy requests receive an assistant `function_call` and can send the result back with role `function` and the matching function name. Keep using the legacy fields for that exchange.

### Store and retrieve conversations

Send `POST /v1/infero/conversations` with a product Bearer key and an empty body or `{}` as JSON. HTTP 201 returns the conversation `id`, `revision` (initially 0), and `created_at`, `updated_at`, and `expires_at` timestamps. New conversations are empty and expire 30 days after creation. Use the same product Bearer key for these routes.

| Method | Path | Result |
| --- | --- | --- |
| GET | `/v1/infero/conversations/{id}` | Conversation metadata, including the current revision. |
| GET | `/v1/infero/conversations/{id}/messages` | Ordered message records with `position`, `message`, and `created_at`. |
| DELETE | `/v1/infero/conversations/{id}` | HTTP 204. Deletion also removes stored messages and turn records. |

The messages route accepts `limit` from 1 to 100 (default 50). When `has_more` is true, send the returned `next_cursor` as `after` on the next request. Positions and cursors are decimal strings to preserve PostgreSQL bigint precision. Missing, expired, or other projects' conversations return 404.

#### Submit a conversation turn

Send `POST /v1/infero/conversations/{id}/turns` with a product Bearer key and an `Idempotency-Key` header. The body contains `expected_revision` and either one `user` message in `message` or an array of tool messages in `tool_results`. Optional fields include `model`, the output-token allowance, `tools`, `tool_choice`, and `parallel_tool_calls`.

```json
{
  "expected_revision": 0,
  "message": { "role": "user", "content": "My name is Ada." },
  "max_completion_tokens": 512
}
```

A successful response includes `conversation_id`, the incremented `revision`, and the Chat Completions object in `completion`. Infero sends the stored history with the new input and commits the input and assistant reply together. When the assistant requests tools, submit one result per pending call ID in the next turn. Use a model that supports ordered history for follow-up turns. Each successful turn refreshes the 30-day expiry.

Retry the same logical turn with the same key and revision to replay a committed result or retry a failed attempt. Use a new key and the latest revision for a new turn. Conflicting payloads, stale revisions, and competing in-progress turns return HTTP 409. Turn submission is nonstreaming.

Expired records become inaccessible immediately. To physically remove expired records, run one bounded batch from `console/` with `node --env-file=.env scripts/purge-conversations.mjs 100`. The command reports the number deleted and accepts a batch size from 1 to 1,000. Run it from your deployment scheduler for regular cleanup.

### Queue an agent run

Send `POST /v1/infero/runs` with a product Bearer key and an `Idempotency-Key` header. The response is HTTP 202 with the run ID. Reusing the same key and normalized input returns the same ID. Changing input under that key returns HTTP 409.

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

The worker uses the project's authorized model routes and only runs named built-in text tools and MCP tools approved for the workspace. Each model attempt reserves its estimated input and output allowance from the run's token budget. The wall-time deadline starts at enqueue. A reclaimed run fails if the previous worker started a tool without recording completion.

From `console/`, run one queued job with `node --env-file=.env scripts/agent-worker.mjs`, or add `--watch` to keep processing.

Use a product key from the same project to inspect or cancel a run.

| Method | Path | Result |
| --- | --- | --- |
| GET | `/v1/infero/runs/{id}` | State, deadlines, model step count, reserved token total, and any result or error code. |
| GET | `/v1/infero/runs/{id}/events?after=0&limit=50` | Ordered events and a cursor for the next page or poll. |
| POST | `/v1/infero/runs/{id}/cancel` | The resulting run status. Repeated requests return the same terminal state. |

Event sequence numbers and `next_cursor` are decimal strings. Reuse `next_cursor` as `after` even if `has_more` is false when polling for new events. Missing runs and runs owned by another project return HTTP 404. Cancellation prevents late worker writes immediately. A worker with an inference request in flight aborts it on its next lease heartbeat.

### Configure read-only MCP tools

A deployment operator can register a Streamable HTTP MCP server for a workspace. Set `MCP_ALLOWED_HOSTS` to a comma-separated list of exact hostnames on the worker and configuration environment. Use a scoped bearer credential with read-only access. Infero uses the operator's approved names and schemas to expose tools and uses the server's list to confirm availability. Server annotations alone cannot approve a tool.

Example configuration file:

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

Provide the bearer token through `MCP_CONNECTION_TOKEN` when running `node --env-file=.env scripts/configure-mcp.mjs <workspace-id> <config.json>` from `console/`. The token is encrypted for that workspace and connection. Include `mcp_docs__lookup` in a run's `tools` list to enable the example. Set a tool timeout that covers initialization, discovery, and invocation.

Infero supports MCP protocol version `2025-06-18` over HTTPS with JSON or SSE responses. It rejects redirects and private or reserved IPv4 destinations, pins the permitted DNS address for the connection, and accepts bounded text tool results. Ambiguous calls fail the run without being replayed. [MCP Streamable HTTP](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)

### Cache eligible text responses

Enable **Semantic cache** under a product's settings. Infero can reuse successful buffered text responses for one user message with optional system or developer instructions. It recognizes common polite prefixes for a small set of task verbs, then checks the preserved task text and lexical similarity. Changes to task arguments, instructions, output allowance, deployment, or routing configuration miss the cache.

Send `Cache-Control: no-store` or `Cache-Control: private` to bypass cache reads and writes. Streams, tools, JSON formats, stored conversation turns, and agent runs also bypass it. A hit still passes project admission and returns `X-Infero-Cache: HIT`, `usage.cache_hit: true`, and zero upstream tokens.

Entries expire after 15 minutes. Use **Clear cached responses** on the product page to delete its entries. To remove up to 500 expired rows across projects, run `node --env-file=.env scripts/purge-semantic-cache.mjs` from `console/`.

### Complete responses

Responses include these fields.

- `id` begins with `chatcmpl-`. The audit identifier in `X-Request-Id` is the raw request UUID.
- `object` is `chat.completion`, and `created` is a Unix timestamp in seconds.
- `choices[0]` contains `index`, `message.role`, `message.content`, and a normalized `finish_reason`.
- `model` and `provider` identify the selected route that served the response.
- `usage` includes `prompt_tokens`, `completion_tokens`, `total_tokens`, and the `estimated` flag.

### Streaming responses

Use `curl -N` to view events as they arrive.

```sh
curl -sS -N -i http://localhost:3000/v1/chat/completions \
  -H "Authorization: Bearer ${INFERO_API_KEY}" \
  -H "Content-Type: application/json" \
  --data '{"stream":true,"messages":[{"role":"user","content":"Explain rate limits in two sentences."}]}'
```

For a successful stream, the server returns `text/event-stream`. Each message is an SSE `data:` frame.

1. An assistant role chunk opens the response.
2. Content chunks contain text in `choices[0].delta.content`. Append those fragments as they arrive.
3. The finish chunk sets `finish_reason`. When enabled, the final usage chunk has an empty `choices` array. Explicit `include_usage: true` also adds `usage: null` to the preceding chunks.
4. `data: [DONE]` marks success.

Before the stream opens, failures can return a normal JSON error with an HTTP status. If a failure happens mid-stream, Infero emits an error frame and closes. Treat an error frame or a closed stream without `[DONE]` as incomplete. Use `X-Request-Id` to correlate either response style with the audit log. With the original buffered Gemma endpoint, the stream emits the complete reply as one piece. See [Hugging Face Space](#hugging-face-space) for native streaming.

### Errors and retry behavior

Preflight JSON errors and midstream SSE error frames use `{"error":{"message":"…","type":"…","param":null,"code":null}}`. Field validation can populate `param`, and project limits populate `code`.

| HTTP status | Cause or next action |
| --- | --- |
| 400 | Invalid JSON or request fields. Check the [request contract](#request-contract). |
| 401 | The product key is missing, invalid, expired, or revoked. |
| 413 | The request exceeds the body size limit. |
| 415 | Send the body as `application/json`. |
| 429 | Project limit reached. Inspect `error.code` and `Retry-After` when present. |
| 502 | Upstream request, connection, or response error. Inspect the audit attempts. |
| 503 | Capacity, provider credentials, quota, or eligible models are unavailable. |
| 504 | The gateway timed out. Use the request ID to identify the attempted provider. |

A disconnected client can appear as 499 in the audit log. The response may already be gone.

| Project limit code | Retry behavior |
| --- | --- |
| `project_rate_limit` | The response sends `Retry-After: 60`. |
| `project_concurrency_limit` | The response sends `Retry-After: 1`. |
| `project_token_budget` | Reduce the requested allowance, raise the budget, or wait for the UTC reset. When active reservations are the only blocker, Infero sends `Retry-After: 1`. |

## Distributed inference workers

Apply migration 24 and set `INFERENCE_QUEUE_ENABLED=1` on the gateway. From each worker host, run the following command from `console/` using the gateway's PostgreSQL connection and `PROVIDER_CREDENTIALS_KEY`. The worker claims directly from the private database. Omit `--watch` to process at most one job.

```sh
node --env-file=.env scripts/inference-worker.mjs --watch
```

Send `X-Infero-Queue: 1` to opt a buffered text request into the queue on `POST /v1/chat/completions`. The same request waits for the normal completion response. Streaming, inline images, and requests with `Cache-Control: private` or `no-store` are ineligible. The queue stores the normalized request while work is active, clears it on a terminal transition, and clears the result on delivery. Watching workers prune terminal rows after one hour. Provider credentials are loaded in the worker for the job's workspace.

The 180-second request budget includes queueing and recovery. Workers renew their 10-second leases while inference runs. An interrupted job can be reclaimed up to a total of three claims, so an upstream request may execute more than once. Client disconnect cancels outstanding work. The `inference_queue_metrics` database view reports queue depth and oldest queued age per workspace and project when there is claimable backlog. Call records track initial queue delay and the final completed worker attempt separately from end-to-end duration.

## Audit log and performance metrics

**Audit log** shows console chat and product API requests together. Filter by source or paste the raw request UUID from `X-Request-Id`. Click a request ID to open its detail page.

| View | What Infero records or calculates |
| --- | --- |
| Audit list | UTC start time, source, product and key prefix when identified, provider and serving model, outcome, total request duration, and token counts. |
| Request detail | Ordered attempts, skipped providers, time to first text, provider-attempt duration, and failure or timeout reasons. Requests that fail validation or admission can have zero attempts. |
| Provider health | Rolling 24-hour attempts, success rate, p95 attempt latency, rate-limit counts, and fallback rate by provider and model. Fallback rate is the share of that row's successes that occurred after an earlier routing entry. |
| Fastest models | Median and p90 latency, attempts, completion rate, and last attempt, separated by traffic type. The [ranking rules](#fastest-models) determine eligibility for speed priority. |
| Overview and product usage | Lifetime request and token totals with seven days of activity. The workspace overview adds a provider-traffic breakdown. Product limits show successful usage in the current UTC calendar month. |

Infero uses reported token counts when present, including Gemma's metered endpoints when enabled. Otherwise it estimates roughly one token per four Unicode code points of input and output and flags the counts. If the server stops during a request, the audit entry can remain unfinished.

## Architecture and data

```text
Browser admin session ──> Console pages and chat ───────┐
                                                       ├─> Inference gateway ─> Upstream provider
Application bearer key ─> /v1/chat/completions ─────────┘          │
                                                                 └─> PostgreSQL
```

| Part | Responsibility |
| --- | --- |
| [`console/app/`](console/app/) | Next.js App Router pages, sign-in routes, product API, provider setup, and the chat stream. |
| [`console/proxy.js`](console/proxy.js) | Protects console routes with the admin session and leaves the product bearer-key endpoints to their own authentication. |
| [`console/lib/`](console/lib/) | Provider adapters, routing and timeout rules, project admission, session handling, credentials, and telemetry queries. |
| [`console/db/`](console/db/) | PostgreSQL schema and numbered upgrades. |
| [`console/scripts/`](console/scripts/) | Agent and inference workers, model evaluations, MCP configuration, cleanup commands, and provider maintenance. |
| [`app.py`](app.py) | Standalone Gradio frontend and Gemma generation endpoints for Hugging Face ZeroGPU. |

PostgreSQL stores products, API key digests and lifecycle metadata, settings, encrypted provider credentials, cooldowns, sessions, and request and attempt records. Audit tables record timing and usage metadata. They omit prompt and answer text. Console chat history stays in browser storage, and prompts are sent to the upstream provider chosen by routing. Provider data handling follows that provider's account terms. Durable conversations, agent runs, cache entries, and queued inference store application content according to their feature-specific retention and cleanup rules.

### Workspace isolation

Product keys determine the workspace and project for each API request. Routing settings, provider credentials, cooldowns, and audit records are scoped by workspace. Stored conversations, agent runs, and inference jobs also enforce project ownership. Semantic cache entries are partitioned by workspace and project, and MCP connections are shared within their configured workspace.

Existing deployments are backfilled into the default workspace by migrations 19 and 20. The built-in admin console operates in that workspace. Workspace switching and self-service provisioning are outside the current console scope.

## Configuration and operations

### Environment variables

| Variable | Where | Purpose |
| --- | --- | --- |
| `POSTGRES_PASSWORD` | `console/.env` | Password used to initialize the PostgreSQL container. It must match the password in `DATABASE_URL`. |
| `POSTGRES_PORT` | `console/.env` | Host-side port for the local container, default 5433. If it changes, update `DATABASE_URL` too. |
| `DATABASE_URL` | `console/.env` | PostgreSQL connection string used by Infero. Compose defaults to database `gemma` and user `gemma`. |
| `ADMIN_PASSWORD` | `console/.env` | Password for the built-in `admin` account. |
| `PROVIDER_CREDENTIALS_KEY` | `console/.env` | Exactly 64 hexadecimal characters used to encrypt and decrypt provider keys. Preserve it separately when backing up PostgreSQL. |
| `INFERENCE_QUEUE_ENABLED` | Gateway environment | Set to `1` to accept the buffered inference queue opt-in header. Off by default. |
| `MCP_ALLOWED_HOSTS` | Agent worker and MCP configuration environment | Comma-separated exact hostnames approved for MCP connections. |
| `MCP_CONNECTION_TOKEN` | MCP configuration command | Bearer credential supplied when configuring an MCP connection. |
| `SPACE_METERED` | `console/.env` | Set to `true` to use Gemma's `generate_metered` endpoint when native streaming is off. Defaults to false. |
| `SPACE_STREAMING` | `console/.env` | Set to `true` to use Gemma's `generate_stream` endpoint for streaming requests. Defaults to false. |
| `HF_TOKEN` | Hugging Face Space secret | Grants the Space permission to download the Gemma weights. The console's Hugging Face token is configured separately in **Providers**. |
| `MODEL_ID` | Hugging Face Space variable | Model repository loaded by [`app.py`](app.py), default `google/gemma-4-E2B-it`. |

### Database migrations

[Compose](console/compose.yaml) initializes a fresh volume from `schema.sql` and the numbered files in ascending order. Existing volumes need pending scripts applied manually. Apply only the scripts after the last one already applied, in order, with Next.js stopped. For example, upgrade a database already at migration 22 from `console/` with this command.

```sh
docker compose exec -T db psql -v ON_ERROR_STOP=1 -U gemma -d gemma < db/23-mcp-connections.sql
docker compose exec -T db psql -v ON_ERROR_STOP=1 -U gemma -d gemma < db/24-inference-jobs.sql
```

Migration 19 assigns all existing projects, routing settings, and provider credentials to the default workspace. Existing product keys and credential envelopes retain their identities. Migration 20 scopes product keys, inference settings, provider credentials, cooldowns, and request history by workspace. The built-in admin and console pages operate on the default workspace. The console does not provide workspace switching or account provisioning.

The project has no migration ledger. Track the last migration applied to each deployment. Some early migrations temporarily constrain provider IDs to those available at that release, so replaying them against a newer database can fail.

| File | Adds or changes |
| --- | --- |
| `schema.sql` | Products, API keys, and request records. |
| `02-audit.sql` | Audit sources, duration and errors, and optional product attribution. |
| `03-providers.sql` | Workspace provider settings, cooldowns, and serving route metadata. |
| `04-model-pool.sql` | NVIDIA selection strategies and shared rotation cursor. |
| `05-inception.sql` | Inception as a selectable provider. |
| `06-project-limits.sql` | Product admission, budgets, and reservations. |
| `07-project-routing.sql` | Ordered, per-product model policies. |
| `08-operations.sql` | Provider switches, attempt telemetry, key expiry and rotation. |
| `09-chat-timing.sql` | First-text latency and timeout reasons. |
| `10-model-performance.sql` | Traffic categories, cancellation classification, and workspace chat priority. |
| `11-project-performance.sql` | Per-product speed priority. |
| `12-provider-credentials.sql` | Encrypted provider credential storage. |
| `13-hosted-providers.sql` | Groq, Cloudflare, OpenRouter, Gemini, and the Cloudflare account ID. |
| `14-console-auth.sql` | Admin sessions and sign-in throttling. |
| `15-conversations.sql` | Project-owned conversations, messages, and idempotent turn storage. |
| `16-provider-quota.sql` | Provider quota snapshots and short-lived attempt reservations. |
| `17-quality-evals.sql` | Versioned quality suites, recorded outcomes, and per-split scores. |
| `18-project-quality.sql` | Opt-in quality routing policy for projects. |
| `19-workspaces.sql` | Default workspace, its built-in admin membership, and ownership for projects, routing settings, and credentials. |
| `20-workspace-isolation.sql` | Scoped routing and credential keys, audit ownership, and workspace membership safeguards. |
| `21-agent-runs.sql` | Project-owned agent runs, ordered events, and tool invocation checkpoints. |
| `22-semantic-cache.sql` | Opt-in project cache entries and hit accounting. |
| `23-mcp-connections.sql` | Workspace MCP destinations, encrypted credentials, and approved tool definitions. |
| `24-inference-jobs.sql` | Private inference queue, lease state, and timing metrics. |

### Import legacy provider keys

After the credential and hosted-provider migrations, keep the old `HF_TOKEN`, `NVIDIA_API_KEY`, or `INCEPTION_API_KEY` values available to the importer. Set `PROVIDER_CREDENTIALS_KEY` first. From `console/`, run the following command.

```sh
node --env-file=.env scripts/import-provider-keys.mjs
```

The importer adds missing database entries and verifies the encrypted copies. It aborts if a stored key differs from the environment key. Normal console routing reads PostgreSQL keys. Use **Test connection** in Providers to verify imported credentials with the upstream.

### Refresh the NVIDIA catalog

Save and verify an NVIDIA key in **Providers**, then run the following from `console/`.

```sh
node --env-file=.env scripts/sync-nvidia-catalog.mjs
```

The script reads the encrypted NVIDIA credential from PostgreSQL and matches NVIDIA Build's free-endpoint catalog and chat labels against hosted API model IDs. Review the resulting change to `console/lib/nvidia-catalog.json` before rebuilding the console.

### Run and back up Infero

- To run the Next.js production server, use `npm run build` followed by `npm start` from `console/`.
- Serve remote deployments over HTTPS. Configure the proxy to pass server-sent events without buffering, forward the public host and scheme, and allow a response timeout longer than 185 seconds.
- Persist PostgreSQL data and test database restores. A database backup needs the original `PROVIDER_CREDENTIALS_KEY` to recover provider credentials. Back up the key separately from the database.
- For a local database backup, run this from `console/`.

  ```sh
  docker compose exec -T db pg_dump -U gemma -d gemma --format=custom > infero.dump
  ```

- `docker compose stop` stops the database container while keeping the data volume. Start it again with `docker compose up -d --wait`.
- Use `npm run build` to check the console build. Use the [first API request](#first-api-request) and its [streaming variant](#streaming-responses) to verify a configured product route.

### Verify the gateway

With Docker running and Node.js 22.15+ on the 22.x line or 23.5+, run the roadmap suite and production build from the repository root. The suite uses disposable PostgreSQL and stub upstream providers.

```sh
npm --prefix console run test:roadmap
npm --prefix console run build
```

## Hugging Face Space

The Space runs as a separate Gradio app and defaults to `google/gemma-4-E2B-it`. The README front matter configures the Space's Gradio version, Python version, and entry point. The console's adapter targets the Space identified in [`provider-config.js`](console/lib/provider-config.js), currently `AishwaryGathe/gemma4-api`. If you deploy the Space under a different Hugging Face account, update `spaceId` there, and the URLs in [`test_api.sh`](test_api.sh) and the examples below, to match.

1. Configure ZeroGPU in the Space settings and add a Space secret called `HF_TOKEN` with access to the model weights.
2. Deploy [`app.py`](app.py) and [`requirements.txt`](requirements.txt) to the Space. The optional `MODEL_ID` variable selects which model weights to load.
3. Save a token with access to the Space in Infero's **Providers → Hugging Face** card.
4. For measured usage or native streaming, deploy the corresponding endpoints before enabling `SPACE_METERED` or `SPACE_STREAMING` in the console environment. Restart Next.js after changing the flags.

| Gradio endpoint | Result |
| --- | --- |
| `/generate` | Buffered response text. |
| `/generate_metered` | Buffered response text, input tokens, and output tokens. |
| `/generate_stream` | Progress events with cumulative text, followed by final text and token counts. Infero converts cumulative text to incremental chunks. |

To use the Space directly, export a token with Space access as `HF_TOKEN`. Submit a Gradio job and read the SSE result. This example uses `jq` for JSON handling.

```sh
space_url=https://aishwarygathe-gemma4-api.hf.space
event_id=$(curl -fsS "${space_url}/gradio_api/call/generate" \
  -H "Authorization: Bearer ${HF_TOKEN}" \
  -H "Content-Type: application/json" \
  --data '{"data":["Explain inference in one sentence.",128]}' | jq -er '.event_id')
curl -fsS -N "${space_url}/gradio_api/call/generate/${event_id}" \
  -H "Authorization: Bearer ${HF_TOKEN}"
```

For Python direct Space access, install `gradio_client` and call the named endpoint.

```python
import os
from gradio_client import Client

space = Client("AishwaryGathe/gemma4-api", token=os.environ["HF_TOKEN"])
print(space.predict("Explain inference in one sentence.", 128, api_name="/generate"))
```

The repository also includes [`test_api.sh`](test_api.sh) for a basic direct Space smoke test. It uses `HF_TOKEN` or the macOS Git credential helper when available.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| PostgreSQL connection refused | Start Docker, run `docker compose up -d --wait`, and check the host port in `DATABASE_URL`. |
| Startup fails with a missing relation or column | Apply the [pending migrations](#database-migrations) in order. Fresh-volume initialization runs only when PostgreSQL creates its data directory. |
| Admin sign-in returns to the login page | Verify the username and `ADMIN_PASSWORD`, check the database, and allow the five-minute attempt window to reset if throttled. On a remote host, use HTTPS and confirm the proxy forwards the public scheme and host. |
| Provider shows a missing or unreadable key | Use **Verify and save** for a missing key. If keys became unreadable after a restore, restore the original `PROVIDER_CREDENTIALS_KEY` or enter replacement keys. |
| Connection check fails | Check token scope, service account and quota. Cloudflare also needs the account ID that matches its token. |
| A request served a different model than expected | Search by request ID. Check project inheritance, speed priority, credential and disabled status, cooldowns, and attempt reasons. |
| Project API returns HTTP 429 | Read the [project error code](#errors-and-retry-behavior) and check the product's rate, concurrency, or monthly token setting. |
| Chat repeatedly switches away from a model | Check first-text time and timeout reasons. The 6-second threshold applies to workspace chat with fallback, and buffered endpoints produce first text only after completing. |
| SSE output arrives at once or stops early | Check reverse-proxy buffering and timeouts, confirm native provider streaming is available, and inspect the audit outcome. |
| A model appears under **Collecting data** | Use the matching traffic tab and wait for enough successful samples within the 24-hour window. |
| Hugging Face provider check fails with a 404 | Confirm the Space named by `spaceId` in [`provider-config.js`](console/lib/provider-config.js) exists, is running, and is readable by the saved token. |

## Author

Created and maintained by [Aishwary Gathe](https://github.com/AishwaryGathe).
