# T-005 · conversation storage

**Status** Complete
**Depends on** T-002
**Size** M (one session)
**Blocked by** —

## Goal

Fresh and upgraded databases accept creates.

## Context to read first

- `docs/plan/02-CONTRACTS.md` § Conversations
- `console/db/schema.sql`
- `console/compose.yaml`

## Files

- Create `console/db/15-conversations.sql`, `console/lib/conversations.js`, `console/app/v1/multi-llm/conversations/route.js`, `console/test/roadmap/conversation-storage.test.js`.
- Modify `console/compose.yaml`, `console/proxy.js`.

## Implementation notes

Create project-owned conversation, message and turn storage. Add create endpoint and verify migration preserves existing projects and key identities.

## Acceptance criteria

- [x] `npm --prefix console run test:roadmap -- conversation-storage` exits 0 against the fixture harness. Fresh and upgraded databases accept creates. Invalid keys cause zero writes.
- [x] `npm --prefix console run build` exits 0.

The production HTTP smoke test verified empty-body creation with a product Bearer key and 401 for a missing key. Migration 15 was verified on disposable databases.

## Out of scope

Workspace migration and P2 feature rollout are tracked from T-017 onward. The standalone Space API is outside this slice.

## Commit

`feat: conversation storage`
