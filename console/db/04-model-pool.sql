BEGIN;
ALTER TABLE inference_settings
  ADD COLUMN IF NOT EXISTS nvidia_mode text NOT NULL DEFAULT 'all' CHECK(nvidia_mode IN ('all','selected','single')),
  ADD COLUMN IF NOT EXISTS nvidia_selection text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS nvidia_cursor bigint NOT NULL DEFAULT 0;
COMMIT;
