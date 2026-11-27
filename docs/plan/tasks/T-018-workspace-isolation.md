# T-018 · workspace isolation

**Status** Complete
**Depends on** T-017
**Size** M (one session)
**Blocked by** —

## Goal

Two-workspace fixtures deny cross-tenant reads and mutations.

## Context to read first

- `docs/plan/02-CONTRACTS.md` § Workspaces and execution
- `console/lib/admin.js`
- `console/lib/provider-credentials.js`

## Files

- Create `console/lib/workspaces.js`, `console/test/roadmap/workspace-isolation.test.js`.
- Modify `console/lib/admin.js`, `console/lib/provider-credentials.js`, `console/lib/api-keys.js`.

## Implementation notes

Apply scope in credential/admin APIs and key resolution. Bind admin principal to membership, with one trusted identity bootstrap. Keep workspace-scoped console rollout gated until settings and audit reads pass equivalent coverage.

## Acceptance criteria

- [x] `npm --prefix console run test:roadmap -- workspace-isolation` exits 0 against the fixture harness. Two-workspace fixtures deny cross-tenant reads and mutations. Last owner removal fails. Legacy workspace routes still pass.
- [x] `npm --prefix console run build` exits 0.

Migration 20 scopes settings, credentials, cooldowns, and audit ownership. The console stays bound to the default workspace. Tests verify existing sessions and credentials, a concurrent last-owner race, and product/model/conversation isolation. The built server was checked over HTTP for default and foreign project and audit visibility.

## Out of scope

New public OpenAI endpoints and any workspace changes outside this feature’s documented ownership checks.

## Commit

`feat: workspace isolation`
