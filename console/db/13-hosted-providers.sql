BEGIN;
ALTER TABLE inference_settings
  DROP CONSTRAINT IF EXISTS inference_settings_preferred_check,
  DROP CONSTRAINT IF EXISTS inference_settings_disabled_providers_check,
  ADD CONSTRAINT inference_settings_preferred_check
    CHECK (preferred IN ('gemma','nvidia','inception','groq','cloudflare','openrouter','gemini')),
  ADD CONSTRAINT inference_settings_disabled_providers_check
    CHECK (disabled_providers <@ ARRAY['gemma','nvidia','inception','groq','cloudflare','openrouter','gemini']::text[]);
ALTER TABLE provider_credentials ADD COLUMN IF NOT EXISTS account_id text;
ALTER TABLE provider_credentials
  DROP CONSTRAINT IF EXISTS provider_credentials_provider_check,
  DROP CONSTRAINT IF EXISTS provider_credentials_account_id_check,
  ADD CONSTRAINT provider_credentials_provider_check
    CHECK (provider IN ('gemma','nvidia','inception','groq','cloudflare','openrouter','gemini')),
  ADD CONSTRAINT provider_credentials_account_id_check
    CHECK (
      (provider='cloudflare' AND account_id IS NOT NULL AND account_id ~ '^[0-9a-f]{32}$') OR
      (provider<>'cloudflare' AND account_id IS NULL)
    );
COMMIT;
