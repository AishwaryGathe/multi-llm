# T-002 · canonical messages

**Status** Complete
**Depends on** T-001
**Size** M (one session)
**Blocked by** —

## Goal

Public clients can send ordered conversation history and request output allowances beyond 1,024 tokens on eligible deployments.

## Context to read first

- `docs/plan/02-CONTRACTS.md` § Gateway and OpenAI compatibility
- `console/lib/space.js`
- `console/lib/hosted-chat.js`

## Files

- Create `console/lib/chat-request.js`, `console/test/roadmap/canonical-messages.test.js`.
- Modify `console/lib/space.js`, `console/lib/hosted-chat.js`, `console/app/v1/chat/completions/route.js`.

## Implementation notes

Validate ordered histories and normalize token ceilings. Implement the minimum verified per-deployment context and output limits here. T-012 extends that metadata for generalized capability routing. Apply the requested allowance to admission and every candidate, including fallbacks. Pass native arrays upstream. Gate multi-turn on verified adapters and keep the legacy single-prompt Space path for single-message requests.

## Acceptance criteria

- [x] `npm --prefix console run test:roadmap -- canonical-messages` exits 0 against the fixture harness. A stub receives two user turns and the earlier assistant reply in order. Unsupported legacy combinations fail before upstream dispatch.
- [x] Complete and SSE fixtures both preserve earlier assistant turns and forward a 2,048-token allowance unchanged on an eligible stub.
- [x] An explicit 1,024-token-only deployment rejects that allowance. Auto routing skips it, and insufficient project budget yields the existing limit error. Assert zero upstream calls on rejection.
- [x] Before release, run a live smoke test with an authorized, documented deployment that accepts and generates beyond 1,024 output tokens on a controlled prompt. Record the model, requested allowance, measured completion tokens and finish reason.
- [x] `npm --prefix console run build` exits 0.

Live adapter smoke used Groq `openai/gpt-oss-20b` with an ordered four-message history and a 2,048-token allowance. The provider reported 2,048 measured completion tokens and finish reason `length`. Complete and SSE route-level checks used disposable Postgres and a local provider stub.

## Out of scope

Workspace migration and P2 feature rollout are tracked from T-017 onward. The standalone Space API is outside this slice.

## Commit

`feat: canonical messages`
