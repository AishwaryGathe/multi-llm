BEGIN;

ALTER TABLE projects ADD COLUMN semantic_cache_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN semantic_cache_epoch bigint NOT NULL DEFAULT 0;
ALTER TABLE calls ADD COLUMN cache_hit boolean NOT NULL DEFAULT false;

CREATE TABLE semantic_cache_entries (
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  partition_key text NOT NULL,
  prompt_key text NOT NULL,
  embedding jsonb NOT NULL,
  content text NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (workspace_id,project_id,partition_key,prompt_key),
  FOREIGN KEY (project_id,workspace_id) REFERENCES projects(id,workspace_id) ON DELETE CASCADE
);
CREATE INDEX semantic_cache_expiry_idx ON semantic_cache_entries(expires_at);

COMMIT;
