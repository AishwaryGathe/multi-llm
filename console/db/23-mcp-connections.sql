BEGIN;
CREATE TABLE mcp_connections (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  slug text NOT NULL CHECK (slug ~ '^[a-z][a-z0-9-]{0,23}$'),
  endpoint text NOT NULL,
  encrypted_token text NOT NULL,
  tool_allowlist jsonb NOT NULL CHECK (jsonb_typeof(tool_allowlist)='object'),
  PRIMARY KEY (workspace_id,slug)
);
COMMIT;
