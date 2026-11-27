# Progress

**Done** 24 / 24

## P0

- [x] T-001 conformance baseline
- [x] T-002 public multi-turn chat and higher output allowances
- [x] T-003 completion wire parity
- [x] T-004 model discovery
- [x] T-005 conversation storage
- [x] T-006 conversation resources
- [x] T-007 conversation turns
- [x] T-008 tool calling complete
- [x] T-009 tool calling stream
- [x] T-010 javascript sdk
- [x] T-011 python sdk

## P1

- [x] T-012 capability routing
- [x] T-013 quota intelligence
- [x] T-014 quality evaluation
- [x] T-015 quality routing
- [x] T-016 structured json

## P2

- [x] T-017 workspace backfill
- [x] T-018 workspace isolation
- [x] T-019 agent runs
- [x] T-020 agent run lifecycle
- [x] T-021 semantic cache
- [x] T-022 vision input
- [x] T-023 mcp tools
- [x] T-024 distributed workers

## Notes from execution

T-001 passed the baseline suite and production build.

T-002 passed the roadmap suite and production build. Live Groq GPT-OSS 20B reported 2,048 measured completion tokens on a 2,048-token request with finish reason `length`.

T-003 passed the wire-parity suite, full roadmap suite and production build. The wire fixture verifies exactly one audit finalization after cancellation and a successful subsequent request at project concurrency 1.

T-004 passed the full roadmap suite, production build and HTTP smoke for authenticated model discovery with an encoded deployment ID.

T-005 passed fresh and migration-14 upgrade fixtures, the full roadmap suite, production build, and HTTP smoke for empty-body conversation creation.

T-006 passed the full roadmap suite, production build, HTTP smoke, and bounded purge command test.

T-007 passed the full roadmap suite and build. The recovery fixture proves an expired claimant cannot commit or clear a replacement lease while the conversation is still at the same revision.

T-008 passed the full roadmap suite, production build, and live named-call/result round trips on both advertised Groq deployments.

T-009 passed the full roadmap suite, production build, official JavaScript SDK multi-call fixture and live tool-stream smoke tests on Groq GPT-OSS 20B and 120B.

T-010 passed local package installation and consumer type-checking, official JavaScript client conformance, the full roadmap suite, and production build.

T-011 passed isolated wheel installation, official and Multi-LLM Python client conformance, the full roadmap suite, production build, and HTTP smoke for encoded and unencoded model IDs.

T-012 passed all 54 roadmap tests and the production build. Model discovery exposes the versioned capability catalog for verified deployments.

T-013 passed the quota suite, full roadmap suite, production build, and Compose validation. Migration 16 was tested on disposable databases.

T-014 passed the full roadmap suite, production build, and Compose validation. The reporting fixture tests split isolation, immutable suite versions, and parity between CLI and persisted aggregates.

T-015 passed the full roadmap suite, production build, and Compose validation. The holdout report uses the runtime promotion gate. Migration 18 was tested on disposable databases.

T-016 passed all 67 roadmap tests, the production build, and live Groq smoke tests in all three JSON modes on both advertised models.

T-017 passed the fresh and migration-18 upgrade fixtures, all 69 roadmap tests, production build, and Compose validation.

T-018 passed all 74 roadmap tests, production build, Compose validation, and a production HTTP smoke test for default-workspace console pages. Workspace isolation uses migration 20. Allocate migration 21 to T-019.

T-019 passed all 79 roadmap tests, the production build, and Compose validation. The worker uses lease-fenced checkpoints and a local read-only tool registry. Migration 21 was verified on disposable databases.

T-020 passed the full roadmap suite, production build, and HTTP smoke for authenticated run status, cancellation, and event resume.

T-021 passed all 88 roadmap tests, the production build, and Compose validation. Migration 22 was tested against a disposable migration-21 database.

T-022 passed all 92 roadmap tests, the production build, and live Gemini PNG and JPEG adapter smoke tests.

T-023 passed all 96 roadmap tests, the production build, and Compose validation. Migration 23 was verified on disposable databases. Allocate migration 24 to T-024.

T-024 passed all 102 roadmap tests, the production build, and Compose validation. Migration 24 was verified on disposable databases. The worker fixture killed an active process and verified that a replacement completed the request and rejected the stale claim.
