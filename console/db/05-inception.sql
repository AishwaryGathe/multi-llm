BEGIN;
ALTER TABLE inference_settings
  DROP CONSTRAINT IF EXISTS inference_settings_preferred_check,
  ADD CONSTRAINT inference_settings_preferred_check
    CHECK (preferred IN ('gemma', 'nvidia', 'inception'));
COMMIT;
