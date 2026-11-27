# T-014 · quality evaluation

**Status** Complete
**Depends on** T-012, T-013
**Size** M (one session)
**Blocked by** —

## Goal

Pinned fixture runs produce repeatable aggregate scores and keep holdout results separate.

## Context to read first

- `docs/plan/02-CONTRACTS.md` § Routing and structured output
- `console/lib/model-performance.js`
- `console/db/10-model-performance.sql`

## Files

- Create `console/db/17-quality-evals.sql`, `console/scripts/evaluate-models.mjs`, `console/test/roadmap/fixtures/quality.json`, `console/test/roadmap/quality-evaluation.test.js`.
- Modify `console/compose.yaml`.

## Implementation notes

Build deterministic scoring and versioned aggregates, with train and holdout identifiers. Score structured correctness, instruction following and tool selection separately.

## Acceptance criteria

- [x] `npm --prefix console run test:roadmap -- quality-evaluation` exits 0 against the fixture harness. Pinned fixture runs produce repeatable aggregate scores and keep holdout results separate.
- [x] `npm --prefix console run build` exits 0.

The runner scores captured outcomes offline and can persist an immutable suite with repeatable run identities. The bundled fixture is synthetic. The upgrade test starts at migration 16 and compares SQL aggregate results with the CLI output.

## Out of scope

Workspace migration and P2 feature rollout are tracked from T-017 onward. The standalone Space API is outside this slice.

## Commit

`feat: quality evaluation`
