# T-012 · capability routing

**Status** Complete
**Depends on** T-004, T-008
**Size** M (one session)
**Blocked by** —

## Goal

Unknown capability and overflowing context are excluded.

## Context to read first

- `docs/plan/02-CONTRACTS.md` § Routing and structured output
- `console/lib/routing-models.js`
- `console/lib/provider-order.js`

## Files

- Create `console/lib/model-capabilities.js`, `console/test/roadmap/capability-routing.test.js`.
- Modify `console/lib/routing-models.js`, `console/lib/provider-order.js`.

## Implementation notes

Publish versioned capability metadata and filter every candidate before ranking. Seed verified provider/model combinations from conformance fixtures.

## Acceptance criteria

- [x] `npm --prefix console run test:roadmap -- capability-routing` exits 0 against the fixture harness. Unknown capability and overflowing context are excluded. Explicit IDs and project policy survive fallback.
- [x] `npm --prefix console run build` exits 0.

## Out of scope

Workspace migration and P2 feature rollout are tracked from T-017 onward. The standalone Space API is outside this slice.

## Commit

`feat: capability routing`
