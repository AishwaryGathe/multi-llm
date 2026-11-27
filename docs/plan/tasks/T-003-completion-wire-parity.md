# T-003 · completion wire parity

**Status** Complete
**Depends on** T-002
**Size** M (one session)
**Blocked by** —

## Goal

Byte-fragmented SSE, optional usage, preflight errors, midstream failure and cancellation pass.

## Context to read first

- `docs/plan/02-CONTRACTS.md` § Gateway and OpenAI compatibility
- `console/lib/stream-response.js`
- `console/app/v1/chat/completions/route.js`

## Files

- Create `console/test/roadmap/fixtures/openai-chat.json`, `console/test/roadmap/completion-wire-parity.test.js`.
- Modify `console/lib/stream-response.js`, `console/app/v1/chat/completions/route.js`.

## Implementation notes

Normalize errors, stable SSE metadata, finish reasons and explicit usage options. Keep admission and audit finalization shared.

## Acceptance criteria

- [x] `npm --prefix console run test:roadmap -- completion-wire-parity` exits 0 against the fixture harness. Byte-fragmented SSE, optional usage, preflight errors, midstream failure and cancellation pass. Project reservation finalizes once.
- [x] `npm --prefix console run build` exits 0.

## Out of scope

Workspace migration and P2 feature rollout are tracked from T-017 onward. The standalone Space API is outside this slice.

## Commit

`feat: completion wire parity`
