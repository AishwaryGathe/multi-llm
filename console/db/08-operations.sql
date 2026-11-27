BEGIN;
ALTER TABLE inference_settings
  ADD COLUMN IF NOT EXISTS disabled_providers text[] NOT NULL DEFAULT '{}'
    CHECK (disabled_providers <@ ARRAY['gemma','nvidia','inception']::text[]);

ALTER TABLE api_keys
  ADD COLUMN IF NOT EXISTS expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_used_at timestamptz,
  ADD COLUMN IF NOT EXISTS rotated_at timestamptz,
  ADD COLUMN IF NOT EXISTS replaces_key_id uuid REFERENCES api_keys(id);

CREATE TABLE IF NOT EXISTS call_attempts (
  call_id uuid NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
  attempt_no integer NOT NULL,
  provider text NOT NULL,
  model text,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  outcome text NOT NULL CHECK (outcome IN ('pending','succeeded','failed','skipped')),
  duration_ms bigint,
  reason text,
  rate_limited boolean NOT NULL DEFAULT false,
  PRIMARY KEY (call_id, attempt_no)
);
CREATE INDEX IF NOT EXISTS call_attempts_recent ON call_attempts(started_at DESC);
COMMIT;
