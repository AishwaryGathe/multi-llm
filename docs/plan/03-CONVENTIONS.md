# Working conventions

- Use the existing JavaScript ESM Next.js app and pg. Read the installed Next.js guide as directed by console/AGENTS.md.
- Use Node's test runner, stub upstream HTTP services and disposable Postgres. Use Python unittest and standard packaging tools for the SDK. Pin official client versions in conformance fixtures. Select a JSON Schema validator and embedding backend in the owning tasks.
- Continue numbered SQL upgrades from the next available number. Update compose initialization and the existing-volume upgrade steps with each migration. Compare a clean install and a database upgraded from migration 14.
- Run `npm --prefix console ci` and `npm --prefix console run build`. T-001 establishes `npm --prefix console run test:roadmap -- <suite>` and a disposable database harness.
- Keep feature flags off until acceptance passes. Run tests before updating PROGRESS.md. Use one reviewable commit per task and account for existing local changes before staging.
