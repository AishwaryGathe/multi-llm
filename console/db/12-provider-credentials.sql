BEGIN;
CREATE TABLE IF NOT EXISTS provider_credentials (
  provider text PRIMARY KEY CHECK (provider IN ('gemma','nvidia','inception')),
  encrypted_key text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  verified_at timestamptz
);
COMMIT;
