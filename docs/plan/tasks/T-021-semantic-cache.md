# T-021 · semantic cache

**Status** Complete
**Depends on** T-016, T-018, T-019
**Size** M (one session)
**Blocked by** —

## Goal

Equivalent eligible requests hit.

## Context to read first

- `docs/plan/02-CONTRACTS.md` § Cache, vision and workers
- `console/lib/inference.js`
- `console/lib/project-limits.js`

## Files

- Create `console/db/22-semantic-cache.sql`, `console/lib/semantic-cache.js`, `console/test/roadmap/semantic-cache.test.js`.
- Modify `console/compose.yaml`, `console/lib/inference.js`.

## Implementation notes

Calibrate a threshold against labeled near misses. Look up cache only after authorization and admission. Expose exact token accounting and expiration.

## Acceptance criteria

- [x] `npm --prefix console run test:roadmap -- semantic-cache` exits 0 against the fixture harness. Equivalent eligible requests hit. Near misses, private messages, different tenants and changed policy miss.
- [x] `npm --prefix console run build` exits 0.

This slice uses local lexical embeddings and a conservative task-text guard. It matches supported wrapper variants and preserves task text, names, and numbers. Cross-project reuse and general paraphrase matching are outside this slice.

## Out of scope

New public OpenAI endpoints and any workspace changes outside this feature’s documented ownership checks.

## Commit

`feat: semantic cache`
