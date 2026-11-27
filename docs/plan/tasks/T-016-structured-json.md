# T-016 · structured json

**Status** Complete
**Depends on** T-012
**Size** M (one session)
**Blocked by** —

## Goal

Invalid schema and incapable model fail before dispatch.

## Context to read first

- `docs/plan/02-CONTRACTS.md` § Routing and structured output
- `console/lib/chat-request.js`
- `console/lib/hosted-chat.js`

## Files

- Create `console/lib/structured-output.js`, `console/test/roadmap/structured-json.test.js`.
- Modify `console/lib/chat-request.js`, `console/lib/hosted-chat.js`.

## Implementation notes

Validate schema inputs, request native constraints and verify output. Start with complete responses and explicitly reject unsupported streaming combinations.

## Acceptance criteria

- [x] `npm --prefix console run test:roadmap -- structured-json` exits 0 against the fixture harness. Invalid schema and incapable model fail before dispatch. Invalid provider output never returns successful strict JSON.
- [x] `npm --prefix console run build` exits 0.

Live adapter smoke verified JSON object mode, best-effort schemas, and strict schemas on both Groq GPT-OSS deployments. Multi-LLM validates complete output locally and returns explicit errors for invalid JSON, refusal, and truncation. Streaming JSON and tool combinations are outside this slice.

## Out of scope

Workspace migration and P2 feature rollout are tracked from T-017 onward. The standalone Space API is outside this slice.

## Commit

`feat: structured json`
