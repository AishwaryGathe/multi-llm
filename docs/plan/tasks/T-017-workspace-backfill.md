# T-017 · workspace backfill

**Status** Complete
**Depends on** T-015, T-016
**Size** M (one session)
**Blocked by** —

## Goal

Existing keys and credentials remain valid after upgrade.

## Context to read first

- `docs/plan/02-CONTRACTS.md` § Workspaces and execution
- `console/db/schema.sql`
- `console/db/12-provider-credentials.sql`

## Files

- Create `console/db/19-workspaces.sql`, `console/test/roadmap/workspace-backfill.test.js`.
- Modify `console/compose.yaml`.

## Implementation notes

Add ownership columns, workspace and membership tables, and transactional single-workspace backfill. Validate ownership and preserve project identifiers before tightening constraints.

## Acceptance criteria

- [x] `npm --prefix console run test:roadmap -- workspace-backfill` exits 0 against the fixture harness. Existing keys and credentials remain valid after upgrade. Clean and upgraded databases agree on ownership.
- [x] `npm --prefix console run build` exits 0.

Migration 19 preserves the single-workspace keys on settings and credentials for compatibility with existing gateway queries. T-018 handles workspace-aware access. The upgrade fixture uses pre-migration product and provider credentials to complete an inference request after the backfill.

## Out of scope

New public OpenAI endpoints and any workspace changes outside this feature’s documented ownership checks.

## Commit

`feat: workspace backfill`
