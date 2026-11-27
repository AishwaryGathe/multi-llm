BEGIN;
CREATE TABLE IF NOT EXISTS inference_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  preferred text NOT NULL DEFAULT 'gemma' CHECK(preferred IN ('gemma','nvidia')),
  fallback boolean NOT NULL DEFAULT true,
  nvidia_model text NOT NULL DEFAULT 'nvidia/nemotron-3.5-bolt-e4b'
);
INSERT INTO inference_settings(singleton) VALUES(true) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS provider_cooldowns (
  provider text NOT NULL, model text NOT NULL, until_at timestamptz NOT NULL,
  PRIMARY KEY(provider,model)
);
ALTER TABLE calls ADD COLUMN IF NOT EXISTS provider text,
  ADD COLUMN IF NOT EXISTS served_model text,
  ADD COLUMN IF NOT EXISTS routing_note text;
COMMIT;
