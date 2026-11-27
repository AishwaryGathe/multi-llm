# T-024 · distributed workers

**Status** Done\
**Depends on** T-018, T-022, T-023\
**Size** M (one session)\
**Blocked by** —

## Goal

Kill and replace a worker mid-job.

## Context to read first

- `docs/plan/02-CONTRACTS.md` § Cache, vision and workers
- `console/lib/inference.js`
- `console/lib/db.js`

## Files

- Create `console/db/24-inference-jobs.sql`, `console/lib/inference-jobs.js`, `console/scripts/inference-worker.mjs`, `console/test/roadmap/distributed-workers.test.js`.
- Modify `console/compose.yaml`, `console/lib/inference.js`.

## Implementation notes

Route opt-in buffered text requests through private PostgreSQL worker claims with heartbeats, deadlines, and fenced results. Use the gateway flag `INFERENCE_QUEUE_ENABLED=1` and the request header `X-Multi-LLM-Queue: 1`. Record queue delay separately from worker inference time.

## Acceptance criteria

- [x] `npm --prefix console run test:roadmap -- distributed-workers` exits 0 against the fixture harness. Kill and replace a worker mid-job. A stale worker cannot commit. Queued cancellation and retry exhaustions terminate within deadline.
- [x] `npm --prefix console run build` exits 0.

## Out of scope

New public OpenAI endpoints and any workspace changes outside this feature’s documented ownership checks.

## Commit

`feat: distributed workers`
