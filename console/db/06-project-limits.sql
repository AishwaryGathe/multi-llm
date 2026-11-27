BEGIN;
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS requests_per_minute integer NOT NULL DEFAULT 5 CHECK (requests_per_minute > 0),
  ADD COLUMN IF NOT EXISTS concurrent_requests integer NOT NULL DEFAULT 1 CHECK (concurrent_requests > 0),
  ADD COLUMN IF NOT EXISTS monthly_token_budget bigint CHECK (monthly_token_budget > 0);

ALTER TABLE calls
  ADD COLUMN IF NOT EXISTS admitted_at timestamptz,
  ADD COLUMN IF NOT EXISTS reserved_tokens integer;

CREATE INDEX IF NOT EXISTS calls_project_admission
  ON calls (project_id, admitted_at DESC) WHERE admitted_at IS NOT NULL;
COMMIT;
