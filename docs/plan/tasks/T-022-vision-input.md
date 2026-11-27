# T-022 · vision input

**Status** Complete
**Depends on** T-012, T-018
**Size** M (one session)
**Blocked by** —

## Goal

Text plus a small image passes.

## Context to read first

- `docs/plan/02-CONTRACTS.md` § Cache, vision and workers
- `console/lib/chat-request.js`
- `console/lib/hosted-chat.js`

## Files

- Create `console/lib/image-parts.js`, `console/test/roadmap/vision-input.test.js`.
- Modify `console/lib/chat-request.js`, `console/lib/hosted-chat.js`.

## Implementation notes

Validate bounded inline images before decoding and routing. Preserve content order and verify the first adapter against image fixtures.

## Acceptance criteria

- [x] `npm --prefix console run test:roadmap -- vision-input` exits 0 against the fixture harness. Text plus a small image passes. Wrong magic bytes, oversized images and text-only routes are rejected. Audit contains no image bytes.
- [x] `npm --prefix console run build` exits 0.

Gemini 3.1 Flash-Lite is the first eligible deployment. Live smoke verified a buffered PNG and streamed JPEG with ordered text and prior conversation messages. Durable turns, remote media, and image output are outside this slice.

## Out of scope

New public OpenAI endpoints and any workspace changes outside this feature’s documented ownership checks.

## Commit

`feat: vision input`
