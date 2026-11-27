# T-023 · mcp tools

**Status** Complete
**Depends on** T-018, T-020, T-021
**Size** M (one session)
**Blocked by** —

## Goal

Mock discovery and tool execution pass.

## Context to read first

- `docs/plan/02-CONTRACTS.md` § Workspaces and execution
- `console/lib/agent-runs.js`
- `console/lib/provider-credentials.js`

## Files

- Create `console/db/23-mcp-connections.sql`, `console/lib/mcp-tools.js`, `console/test/roadmap/mcp-tools.test.js`.
- Modify `console/compose.yaml`, `console/lib/agent-runs.js`.

## Implementation notes

Add configured HTTPS tool discovery and invocation, scoped credentials, stable names and server-side allowlists. Verify read-only permission independently of server descriptions.

## Acceptance criteria

- [x] `npm --prefix console run test:roadmap -- mcp-tools` exits 0 against the fixture harness. Mock discovery and tool execution pass. Redirects to private destinations, unknown tools and cross-workspace credentials fail.
- [x] `npm --prefix console run build` exits 0.

Operators approve read-only tools and schemas per workspace. The connector uses pinned public IPv4 connections and the 2025-06-18 Streamable HTTP protocol. Discovery and execution were verified with a mock server.

## Out of scope

New public OpenAI endpoints and any workspace changes outside this feature’s documented ownership checks.

## Commit

`feat: mcp tools`
