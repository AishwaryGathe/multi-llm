# T-015 · quality routing

**Status** Complete
**Depends on** T-013, T-014
**Size** M (one session)
**Blocked by** —

## Goal

Missing or stale scores retain baseline.

## Context to read first

- `docs/plan/02-CONTRACTS.md` § Routing and structured output
- `console/lib/model-performance.js`
- `console/lib/provider-order.js`

## Files

- Create `console/db/18-project-quality.sql`, `console/test/roadmap/quality-routing.test.js`.
- Modify `console/compose.yaml`, `console/lib/provider-order.js`.

## Implementation notes

Add opt-in project ranking after eligibility and simulate decisions over held-out cases before promotion.

## Acceptance criteria

- [x] `npm --prefix console run test:roadmap -- quality-routing` exits 0 against the fixture harness. Missing or stale scores retain baseline. Opt-in never bypasses policy or quota. Holdout report shows quality and latency deltas.
- [x] `npm --prefix console run build` exits 0.

Quality routing is opt-in for custom buffered project policies with speed priority disabled. Projects pin a run and task class. Promotion compares the train-selected candidate against the first eligible deployment on the holdout split. Structured-output and streaming quality policies are outside this slice.

## Out of scope

Workspace migration and P2 feature rollout are tracked from T-017 onward. The standalone Space API is outside this slice.

## Commit

`feat: quality routing`
