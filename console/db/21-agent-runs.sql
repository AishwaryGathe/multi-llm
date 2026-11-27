BEGIN;

CREATE TABLE agent_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  key_id uuid NOT NULL REFERENCES api_keys(id),
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  input jsonb NOT NULL,
  state text NOT NULL DEFAULT 'queued'
    CHECK (state IN ('queued','running','waiting_approval','completed','failed','canceled')),
  history jsonb NOT NULL DEFAULT '[]',
  steps integer NOT NULL DEFAULT 0,
  tokens_used integer NOT NULL DEFAULT 0,
  lease_epoch bigint NOT NULL DEFAULT 0,
  lease_expires_at timestamptz,
  event_seq bigint NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  deadline_at timestamptz NOT NULL,
  result jsonb,
  error_code text,
  FOREIGN KEY (project_id,workspace_id) REFERENCES projects(id,workspace_id),
  UNIQUE (project_id,idempotency_key)
);

CREATE INDEX agent_runs_claim_idx ON agent_runs(created_at,id)
  WHERE state IN ('queued','running');

CREATE TABLE agent_run_events (
  run_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  sequence bigint NOT NULL,
  kind text NOT NULL,
  data jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (run_id,sequence)
);

CREATE TABLE agent_tool_invocations (
  run_id uuid NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  step integer NOT NULL,
  tool_name text NOT NULL,
  state text NOT NULL CHECK (state IN ('started','completed')),
  PRIMARY KEY (run_id,step)
);

COMMIT;
