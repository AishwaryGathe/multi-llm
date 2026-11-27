BEGIN;
ALTER TABLE calls
  ALTER COLUMN project_id DROP NOT NULL,
  ALTER COLUMN key_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'product' CHECK (source IN ('chat','product')),
  ADD COLUMN IF NOT EXISTS duration_ms bigint,
  ADD COLUMN IF NOT EXISTS error_message text;
CREATE INDEX IF NOT EXISTS calls_time_id ON calls(started_at DESC, id DESC);
COMMIT;
