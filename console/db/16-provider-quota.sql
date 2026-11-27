BEGIN;

CREATE TABLE provider_quota_snapshots (
  provider text NOT NULL,
  credential_id text NOT NULL,
  model text NOT NULL,
  dimension text NOT NULL CHECK (dimension IN ('requests','tokens','concurrency')),
  remaining bigint NOT NULL CHECK (remaining >= 0),
  quota_limit bigint CHECK (quota_limit >= remaining),
  observed_at timestamptz NOT NULL,
  reset_at timestamptz NOT NULL CHECK (reset_at > observed_at),
  PRIMARY KEY (provider, credential_id, model, dimension)
);

CREATE TABLE provider_quota_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL,
  credential_id text NOT NULL,
  model text NOT NULL,
  tokens bigint NOT NULL CHECK (tokens > 0),
  expires_at timestamptz NOT NULL
);

CREATE INDEX provider_quota_reservation_scope_idx
  ON provider_quota_reservations(provider, credential_id, model, expires_at);

COMMIT;
