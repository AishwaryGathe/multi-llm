CREATE TABLE projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects,
  prefix text NOT NULL,
  digest text UNIQUE NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);
CREATE TABLE calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects,
  key_id uuid NOT NULL REFERENCES api_keys,
  started_at timestamptz NOT NULL DEFAULT now(),
  status integer,
  submitted boolean NOT NULL DEFAULT false,
  input_tokens integer,
  output_tokens integer,
  estimated boolean NOT NULL DEFAULT true
);
CREATE INDEX calls_project_time ON calls(project_id, started_at);
