# T-013 · quota intelligence

**Status** Complete
**Depends on** T-005, T-012
**Size** M (one session)
**Blocked by** —

## Goal

Concurrent requests never overspend known capacity.

## Context to read first

- `docs/plan/02-CONTRACTS.md` § Routing and structured output
- `console/lib/quota.js`
- `console/lib/providers.js`

## Files

- Create `console/db/16-provider-quota.sql`, `console/lib/provider-quota.js`, `console/test/roadmap/quota-intelligence.test.js`.
- Modify `console/compose.yaml`, `console/lib/providers.js`.

## Implementation notes

Implement adapter-specific observation and atomic reservations. Preserve existing cooldown as fallback and expose quota reasons in attempt telemetry.

## Acceptance criteria

- [x] `npm --prefix console run test:roadmap -- quota-intelligence` exits 0 against the fixture harness. Concurrent requests never overspend known capacity. Stale snapshots, resets and cancellation release capacity correctly.
- [x] `npm --prefix console run build` exits 0.

Groq supplies request and token observations. The reservation schema supports known concurrency capacity, and the fixture seeds it directly. Other providers continue to use cooldowns. Migration 16 was tested on disposable clean and upgraded databases.

## Out of scope

Workspace migration and P2 feature rollout are tracked from T-017 onward. The standalone Space API is outside this slice.

## Commit

`feat: quota intelligence`
