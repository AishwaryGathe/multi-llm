# T-009 · tool calling stream

**Status** Complete
**Depends on** T-003, T-007, T-008
**Size** M (one session)
**Blocked by** —

## Goal

Official event consumers reconstruct multiple calls.

## Context to read first

- `docs/plan/02-CONTRACTS.md` § Tools and SDKs
- `console/lib/stream-response.js`
- `console/lib/chat-tools.js`

## Files

- Create `console/test/roadmap/fixtures/tool-stream.json`, `console/test/roadmap/tool-calling-stream.test.js`.
- Modify `console/lib/stream-response.js`, `console/lib/hosted-chat.js`, `console/lib/conversations.js`.

## Implementation notes

Preserve indexed tool deltas and treat first visible tool output as the fallback cutoff. Support persisted assistant calls and batched tool results.

## Acceptance criteria

- [x] `npm --prefix console run test:roadmap -- tool-calling-stream` exits 0 against the fixture harness. Official event consumers reconstruct multiple calls. Partial call failure never retries another provider or commits conversation history.
- [x] `npm --prefix console run build` exits 0.

OpenAI JavaScript SDK 6.49.0 reconstructs two interleaved calls from the fixture. Live indexed streaming passed on both Groq GPT-OSS deployments. The live deployments support one call per response. Stored turns use buffered completions and accept a batch of correlated results.

## Out of scope

Workspace migration and P2 feature rollout are tracked from T-017 onward. The standalone Space API is outside this slice.

## Commit

`feat: tool calling stream`
