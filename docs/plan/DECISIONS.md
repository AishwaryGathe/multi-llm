# Decisions

## Planning assumptions

- **Compatibility.** Interpret full P0 compatibility as substituting the base URL for the documented Chat Completions and Models workflow. The broader OpenAI platform, including Responses, stored completion CRUD, embeddings, files and batches, needs a dedicated parity milestone if required. Revisit before making a public compatibility claim.
- **Public chat rollout.** Prioritize ordered history and output allowances above 1,024 tokens in T-002. Use provider/model limits and existing project admission to determine the usable allowance. Keep the current default for existing clients. Require a live provider smoke test before advertising the higher limit.
- **Storage.** Keep stateless calls stateless. Put durable conversations in an explicit Multi-LLM namespace with 30-day retention and project ownership. Revisit for contractual retention and regional data residency.
- **Execution.** Make functions client-executed in P0. Limit the P2 harness to authorized read-only tools with bounded execution. Revisit before enabling writes or arbitrary connectors.
- **Rollout.** Reuse Postgres for first deployments of persistence and coordination. Revisit queue or cache infrastructure after load measurements. Start multimodal with image input and text output. Audio, video, URL ingestion and distributed streaming need separate expansions.

## Release dependencies

- Product owner must confirm npm/PyPI names and provide publishing access before registry publication. Local packaging and SDK validation can proceed.
- Infrastructure owner must supply a staging target and workload limits before load-based worker rollout.
- Provider smoke tests require configured test credentials for each integration that will be advertised. Fixture-based tests can proceed offline.
