# T-019 · agent runs

**Status** Complete
**Depends on** T-009, T-018
**Size** M (one session)
**Blocked by** —

## Goal

Fixture run finishes through two tools.

## Context to read first

- `docs/plan/02-CONTRACTS.md` § Workspaces and execution
- `console/lib/inference.js`
- `console/lib/chat-tools.js`

## Files

- Create `console/db/21-agent-runs.sql`, `console/lib/agent-runs.js`, `console/app/v1/multi-llm/runs/route.js`, `console/test/roadmap/agent-runs.test.js`.
- Modify `console/compose.yaml`.

## Implementation notes

Persist a fenced run state machine with a local worker and allowlisted read-only registry. Enforce budgets and record ordered events.

## Acceptance criteria

- [x] `npm --prefix console run test:roadmap -- agent-runs` exits 0 against the fixture harness. Fixture run finishes through two tools. Budget exhaustion, lease recovery and ambiguous tool execution terminate deterministically.
- [x] `npm --prefix console run build` exits 0.

The local worker executes only built-in text transformations. Verification covers a two-tool run, request deduplication, budgets, ambiguous tool recovery, and an expired worker losing its write fence.

## Out of scope

New public OpenAI endpoints and any workspace changes outside this feature’s documented ownership checks.

## Commit

`feat: agent runs`
