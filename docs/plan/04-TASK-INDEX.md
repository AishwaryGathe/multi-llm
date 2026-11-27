# Task index

| Task | Priority | Deliverable | Depends on |
| --- | --- | --- | --- |
| [T-001](tasks/T-001-conformance-baseline.md) | P0 | conformance baseline | — |
| [T-002](tasks/T-002-canonical-messages.md) | P0 | public multi-turn chat and higher output allowances | T-001 |
| [T-003](tasks/T-003-completion-wire-parity.md) | P0 | completion wire parity | T-002 |
| [T-004](tasks/T-004-model-discovery.md) | P0 | model discovery | T-002 |
| [T-005](tasks/T-005-conversation-storage.md) | P0 | conversation storage | T-002 |
| [T-006](tasks/T-006-conversation-resources.md) | P0 | conversation resources | T-005 |
| [T-007](tasks/T-007-conversation-turns.md) | P0 | conversation turns | T-003, T-006 |
| [T-008](tasks/T-008-tool-calling-complete.md) | P0 | tool calling complete | T-002, T-004 |
| [T-009](tasks/T-009-tool-calling-stream.md) | P0 | tool calling stream | T-003, T-007, T-008 |
| [T-010](tasks/T-010-javascript-sdk.md) | P0 | javascript sdk | T-004, T-009 |
| [T-011](tasks/T-011-python-sdk.md) | P0 | python sdk | T-004, T-009 |
| [T-012](tasks/T-012-capability-routing.md) | P1 | capability routing | T-004, T-008 |
| [T-013](tasks/T-013-quota-intelligence.md) | P1 | quota intelligence | T-005, T-012 |
| [T-014](tasks/T-014-quality-evaluation.md) | P1 | quality evaluation | T-012, T-013 |
| [T-015](tasks/T-015-quality-routing.md) | P1 | quality routing | T-013, T-014 |
| [T-016](tasks/T-016-structured-json.md) | P1 | structured json | T-012 |
| [T-017](tasks/T-017-workspace-backfill.md) | P2 | workspace backfill | T-015, T-016 |
| [T-018](tasks/T-018-workspace-isolation.md) | P2 | workspace isolation | T-017 |
| [T-019](tasks/T-019-agent-runs.md) | P2 | agent runs | T-009, T-018 |
| [T-020](tasks/T-020-agent-run-lifecycle.md) | P2 | agent run lifecycle | T-019 |
| [T-021](tasks/T-021-semantic-cache.md) | P2 | semantic cache | T-016, T-018, T-019 |
| [T-022](tasks/T-022-vision-input.md) | P2 | vision input | T-012, T-018 |
| [T-023](tasks/T-023-mcp-tools.md) | P2 | mcp tools | T-018, T-020, T-021 |
| [T-024](tasks/T-024-distributed-workers.md) | P2 | distributed workers | T-018, T-022, T-023 |

## Feature coverage

| Feature | Tasks |
| --- | --- |
| OpenAI API compatibility | T-001–T-004, T-010–T-011 |
| Multi-turn conversation API | T-002, T-005–T-007 |
| JavaScript and Python SDK | T-010–T-011 |
| Tool and function calling | T-008–T-009 |
| Capability-based model selection | T-012 |
| Provider quota intelligence | T-013 |
| Quality-aware routing | T-014–T-015 |
| Structured JSON outputs | T-016 |
| Agent harness | T-019–T-020 |
| Semantic caching | T-021 |
| Multimodal support | T-022 |
| MCP integration | T-023 |
| Multi-tenant workspaces | T-017–T-018 |
| Distributed inference workers | T-024 |
