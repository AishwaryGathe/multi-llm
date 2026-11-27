# T-006 · conversation resources

**Status** Complete
**Depends on** T-005
**Size** M (one session)
**Blocked by** —

## Goal

Two keys from different projects cannot cross-read or delete.

## Context to read first

- `docs/plan/02-CONTRACTS.md` § Conversations
- `console/lib/conversations.js`
- `console/lib/api-keys.js`

## Files

- Create `console/app/v1/multi-llm/conversations/[id]/route.js`, `console/app/v1/multi-llm/conversations/[id]/messages/route.js`, `console/test/roadmap/conversation-resources.test.js`.
- Modify `console/lib/conversations.js`.

## Implementation notes

Implement metadata, cursor pagination, delete and bounded retention cleanup. Scope all queries by authenticated project.

## Acceptance criteria

- [x] `npm --prefix console run test:roadmap -- conversation-resources` exits 0 against the fixture harness. Two keys from different projects cannot cross-read or delete. Pagination has no gaps and expired conversations disappear.
- [x] `npm --prefix console run build` exits 0.

Production HTTP smoke verified metadata, messages, deletion, and bearer authentication. The purge command runs one batch per invocation and can be run by a deployment scheduler.

## Out of scope

Workspace migration and P2 feature rollout are tracked from T-017 onward. The standalone Space API is outside this slice.

## Commit

`feat: conversation resources`
