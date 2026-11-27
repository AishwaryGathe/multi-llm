BEGIN;
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS prioritize_fast_models boolean NOT NULL DEFAULT false;
COMMIT;
