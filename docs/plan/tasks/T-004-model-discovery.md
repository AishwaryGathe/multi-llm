# T-004 · model discovery

**Status** Complete
**Depends on** T-002
**Size** M (one session)
**Blocked by** —

## Goal

List and retrieve agree with chat selection.

## Context to read first

- `docs/plan/02-CONTRACTS.md` § Gateway and OpenAI compatibility
- `console/proxy.js`
- `console/lib/routing-models.js`

## Files

- Create `console/app/v1/models/route.js`, `console/app/v1/models/[id]/route.js`, `console/test/roadmap/model-discovery.test.js`.
- Modify `console/proxy.js`, `console/lib/routing-models.js`.

## Implementation notes

Derive stable public IDs from allowed project routes, share lookup with chat validation and wire product authentication for discovery.

## Acceptance criteria

- [x] `npm --prefix console run test:roadmap -- model-discovery` exits 0 against the fixture harness. List and retrieve agree with chat selection. Unauthorized model IDs never dispatch.
- [x] `npm --prefix console run build` exits 0.

Production HTTP smoke verified list, URL-encoded retrieval, missing-key rejection, and the console session redirect against the built Next.js server.

## Out of scope

Workspace migration and P2 feature rollout are tracked from T-017 onward. The standalone Space API is outside this slice.

## Commit

`feat: model discovery`
