# T-001 · conformance baseline

**Status** Complete
**Depends on** —
**Size** M (one session)
**Blocked by** —

## Goal

Legacy request and stream succeed.

## Context to read first

- `docs/plan/02-CONTRACTS.md` § Gateway and OpenAI compatibility
- `console/package.json`
- `README.md`

## Files

- Create `console/test/roadmap/baseline.test.js`.
- Modify `console/package.json`.

## Implementation notes

Add a fixture harness with a disposable Postgres instance and a stub provider. Record current admission, SSE, and legacy request behavior before changing the protocol. The suite requires a running Docker engine and Node.js 22.15 or newer on the 22.x line, or Node.js 23.5 or newer. It invokes the route handler with Web Request objects and applies the SQL migrations to a fresh PostgreSQL 17 container. The production build separately checks Next.js route compilation.

## Acceptance criteria

- [x] `npm --prefix console run test:roadmap -- baseline` exits 0 against the fixture harness. Legacy request and stream succeed. Invalid key and project-limit responses retain their status and metadata.
- [x] `npm --prefix console run build` exits 0.

## Out of scope

Workspace migration and P2 feature rollout are tracked from T-017 onward. The standalone Space API is outside this slice.

## Commit

`feat: conformance baseline`
