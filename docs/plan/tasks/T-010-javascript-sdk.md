# T-010 · javascript sdk

**Status** Complete
**Depends on** T-004, T-009
**Size** M (one session)
**Blocked by** —

## Goal

Official JS SDK and Multi-LLM JS SDK pass chat, stream, tool and model fixtures.

## Context to read first

- `docs/plan/02-CONTRACTS.md` § Tools and SDKs
- `console/app/v1/chat/completions/route.js`
- `console/package.json`

## Files

- Create `sdk/javascript/package.json`, `sdk/javascript/src/index.ts`, `sdk/javascript/README.md`, `console/test/roadmap/javascript-sdk.test.js`.
- Modify existing files only as needed for package verification.

## Implementation notes

Ship typed entry points, fetch transport, async SSE iteration and conversation methods. Test an installed package artifact as a consumer.

## Acceptance criteria

- [x] `npm --prefix console run test:roadmap -- javascript-sdk` exits 0 against the fixture harness. Official JS SDK and Multi-LLM JS SDK pass chat, stream, tool and model fixtures. Multi-LLM SDK passes conversation fixtures.
- [x] `npm --prefix console run build` exits 0.

The conformance test installs the packed artifact into a separate consumer, type-checks its public declarations, and exercises the official and Multi-LLM clients against the same gateway fixtures. Registry publication awaits the package-name decision.

## Out of scope

Workspace migration and P2 feature rollout are tracked from T-017 onward. The standalone Space API is outside this slice.

## Commit

`feat: javascript sdk`
