# T-008 · tool calling complete

**Status** Complete
**Depends on** T-002, T-004
**Size** M (one session)
**Blocked by** —

## Goal

Forced tool and tool-result round trip passes.

## Context to read first

- `docs/plan/02-CONTRACTS.md` § Tools and SDKs
- `console/lib/chat-request.js`
- `console/lib/hosted-chat.js`

## Files

- Create `console/lib/chat-tools.js`, `console/test/roadmap/tool-calling-complete.test.js`.
- Modify `console/lib/chat-request.js`, `console/lib/hosted-chat.js`, `console/app/v1/chat/completions/route.js`.

## Implementation notes

Validate declarations, choice and tool results. Gate tools on verified models and normalize complete tool-call results with stable IDs.

## Acceptance criteria

- [x] `npm --prefix console run test:roadmap -- tool-calling-complete` exits 0 against the fixture harness. Forced tool and tool-result round trip passes. Invalid result IDs and unsupported deployments cause zero upstream calls.
- [x] `npm --prefix console run build` exits 0.

Live Groq adapter smoke verified named calls and correlated tool results on GPT-OSS 20B and 120B. These deployments support a single call per response. T-009 handles streaming and stored tool turns.

## Out of scope

Workspace migration and P2 feature rollout are tracked from T-017 onward. The standalone Space API is outside this slice.

## Commit

`feat: tool calling complete`
