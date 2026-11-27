BEGIN;
CREATE TABLE IF NOT EXISTS console_sessions (
  digest text PRIMARY KEY,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS console_sessions_expiry ON console_sessions (expires_at);

CREATE TABLE IF NOT EXISTS console_login_limit (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  attempts integer NOT NULL,
  window_until timestamptz NOT NULL
);
COMMIT;
