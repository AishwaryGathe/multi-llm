# T-020 · agent run lifecycle

**Status** Complete
**Depends on** T-019
**Size** M (one session)
**Blocked by** —

## Goal

Cancel racing a worker produces one terminal state.

## Context to read first

- `docs/plan/02-CONTRACTS.md` § Workspaces and execution
- `console/lib/agent-runs.js`
- `console/app/v1/multi-llm/runs/route.js`

## Files

- Create `console/app/v1/multi-llm/runs/[id]/route.js`, `console/app/v1/multi-llm/runs/[id]/events/route.js`, `console/app/v1/multi-llm/runs/[id]/cancel/route.js`, `console/test/roadmap/agent-run-lifecycle.test.js`.
- Modify `console/lib/agent-runs.js`.

## Implementation notes

Expose status, cursor events and cancel. Fence late worker writes and preserve event ordering in terminal transitions.

## Acceptance criteria

- [x] `npm --prefix console run test:roadmap -- agent-run-lifecycle` exits 0 against the fixture harness. Cancel racing a worker produces one terminal state. Event resume returns ordered records without duplicates.
- [x] `npm --prefix console run build` exits 0.

Cancellation and terminal events commit together and invalidate the active lease. Polling retains the last cursor after an empty page. Verified using a two-project fixture and a production HTTP smoke test.

## Out of scope

New public OpenAI endpoints and any workspace changes outside this feature’s documented ownership checks.

## Commit

`feat: agent run lifecycle`
