BEGIN;
ALTER TABLE call_attempts
  ADD COLUMN IF NOT EXISTS first_text_ms integer,
  ADD COLUMN IF NOT EXISTS timeout_kind text;

CREATE INDEX IF NOT EXISTS call_attempts_first_text_timeouts
  ON call_attempts(provider, model, started_at DESC) WHERE timeout_kind = 'first_text';
COMMIT;
