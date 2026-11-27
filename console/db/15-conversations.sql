BEGIN;

CREATE TABLE conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at timestamptz NOT NULL DEFAULT (CURRENT_TIMESTAMP + interval '720 hours')
);

CREATE INDEX conversations_project_id_idx ON conversations(project_id);
CREATE INDEX conversations_expiry_idx ON conversations(expires_at, id);

CREATE TABLE conversation_messages (
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  position bigint NOT NULL CHECK (position >= 0),
  message jsonb NOT NULL CHECK (jsonb_typeof(message) = 'object'),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (conversation_id, position)
);

CREATE TABLE conversation_turns (
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  idempotency_key text NOT NULL,
  request_hash text NOT NULL,
  state text NOT NULL CHECK (state IN ('in_progress', 'completed', 'failed')),
  lease_expires_at timestamptz,
  result jsonb,
  PRIMARY KEY (conversation_id, idempotency_key),
  CHECK ((state = 'in_progress') = (lease_expires_at IS NOT NULL)),
  CHECK ((state = 'completed') = (result IS NOT NULL)),
  CHECK (result IS NULL OR jsonb_typeof(result) = 'object')
);

COMMIT;
