# Multi-LLM API roadmap

Multi-LLM will expose a provider-neutral inference API, retain conversations on demand, and offer JavaScript and Python clients. The next phase makes route selection sensitive to capability, quota and measured output quality. The final phase adds workspace isolation and optional execution, caching, media and worker services.

## Baseline

The product endpoint accepts exactly one user text message and caps requested output at 1,024 tokens. It already returns complete and SSE responses. Console chat serializes browser-side history into a single provider prompt. Postgres holds project limits, key digests, provider credentials, cooldowns and attempt metrics. The speed ranking already uses p90 latency and completion-rate thresholds. The standalone Space exposes text generation through Gradio.

## Release gates

| Priority | Gate |
| --- | --- |
| P0 | Public Chat Completions accepts ordered multi-turn history, including earlier assistant replies, in both complete and streamed requests. At least one documented model accepts an output allowance above 1,024 tokens. Official JS and Python OpenAI clients pass the pinned Chat Completions and Models matrix. Multi-LLM SDKs also cover durable conversations. Tool calls round-trip with complete and streamed responses. |
| P1 | Routes honor required capabilities, account quota and project policy. Structured output passes schema validation. Quality routing ships behind a per-project switch with a held-out evaluation report. |
| P2 | Workspace isolation passes cross-tenant tests. Each optional feature passes its own functional and failure gates before being enabled. |

Ship public multi-turn and higher output allowances before positioning Multi-LLM as an OpenAI-compatible replacement for the documented chat workflow. Durable conversation storage is a separate API feature. Any broader replacement claim requires a separately verified endpoint matrix.

Track all 14 features in the [task index](04-TASK-INDEX.md). See [decisions](DECISIONS.md) for the compatibility boundary and promotion dependencies.
