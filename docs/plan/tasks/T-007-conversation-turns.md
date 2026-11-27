# T-007 · conversation turns

**Status** Complete
**Depends on** T-003, T-006
**Size** M (one session)
**Blocked by** —

## Goal

Concurrent writes yield one commit.

## Context to read first

- `docs/plan/02-CONTRACTS.md` § Conversations
- `console/lib/conversations.js`
- `console/lib/inference.js`

## Files

- Create `console/app/v1/multi-llm/conversations/[id]/turns/route.js`, `console/test/roadmap/conversation-turns.test.js`.
- Modify `console/lib/conversations.js`.

## Implementation notes

Claim idempotency keys under revision checks, execute outside the transaction, then atomically commit under a lease. Recover expired claims without accepting stale commits.

## Acceptance criteria

- [x] `npm --prefix console run test:roadmap -- conversation-turns` exits 0 against the fixture harness. Concurrent writes yield one commit. Failed calls preserve revision. Identical replay makes zero upstream calls.
- [x] `npm --prefix console run build` exits 0.

Tool-result turns land in T-009. This endpoint implements nonstreaming user turns.

## Out of scope

Workspace migration and P2 feature rollout are tracked from T-017 onward. The standalone Space API is outside this slice.

## Commit

`feat: conversation turns`
