# T-011 · python sdk

**Status** Complete
**Depends on** T-004, T-009
**Size** M (one session)
**Blocked by** —

## Goal

Official Python SDK and Multi-LLM wheel pass protocol fixtures.

## Context to read first

- `docs/plan/02-CONTRACTS.md` § Tools and SDKs
- `console/app/v1/chat/completions/route.js`
- `requirements.txt`

## Files

- Create `sdk/python/pyproject.toml`, `sdk/python/src/multi_llm/__init__.py`, `sdk/python/README.md`, `console/test/roadmap/python-sdk.test.js`.
- Modify existing files only as needed for package verification.

## Implementation notes

Ship sync and async clients with typed inputs and errors and a stream context manager. Exercise a wheel in an isolated environment.

## Acceptance criteria

- [x] `npm --prefix console run test:roadmap -- python-sdk` exits 0 against the fixture harness. Official Python SDK and Multi-LLM wheel pass protocol fixtures. Closing a stream releases its connection.
- [x] `npm --prefix console run build` exits 0.

The fixture builds and installs the wheel in a clean virtual environment. Tests cover sync and asyncio APIs, official OpenAI Python 2.26.0 conformance, replay after a lost response, and actual upstream connection release on stream close or cancellation. Model retrieval accepts both qualified ID path forms. Registry publication awaits the package-name decision.

## Out of scope

Workspace migration and P2 feature rollout are tracked from T-017 onward. The standalone Space API is outside this slice.

## Commit

`feat: python sdk`
