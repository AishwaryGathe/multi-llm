BEGIN;

CREATE TABLE workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80)
);

CREATE TABLE workspace_memberships (
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  principal_id text NOT NULL CHECK (length(btrim(principal_id)) BETWEEN 1 AND 255),
  role text NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
  PRIMARY KEY (workspace_id, principal_id)
);
CREATE INDEX workspace_memberships_principal_idx ON workspace_memberships(principal_id, workspace_id);

INSERT INTO workspaces(id, name)
VALUES ('00000000-0000-4000-8000-000000000001', 'Default workspace');

INSERT INTO workspace_memberships(workspace_id, principal_id, role)
VALUES ('00000000-0000-4000-8000-000000000001', 'admin', 'owner');

ALTER TABLE projects ADD COLUMN workspace_id uuid;
ALTER TABLE inference_settings ADD COLUMN workspace_id uuid;
ALTER TABLE provider_credentials ADD COLUMN workspace_id uuid;

UPDATE projects SET workspace_id='00000000-0000-4000-8000-000000000001';
UPDATE inference_settings SET workspace_id='00000000-0000-4000-8000-000000000001';
UPDATE provider_credentials SET workspace_id='00000000-0000-4000-8000-000000000001';

-- Keep legacy inserts working while the gateway still uses one workspace.
ALTER TABLE projects
  ADD FOREIGN KEY (workspace_id) REFERENCES workspaces(id),
  ALTER COLUMN workspace_id SET DEFAULT '00000000-0000-4000-8000-000000000001',
  ALTER COLUMN workspace_id SET NOT NULL;

ALTER TABLE inference_settings
  ADD FOREIGN KEY (workspace_id) REFERENCES workspaces(id),
  ALTER COLUMN workspace_id SET DEFAULT '00000000-0000-4000-8000-000000000001',
  ALTER COLUMN workspace_id SET NOT NULL;

ALTER TABLE provider_credentials
  ADD FOREIGN KEY (workspace_id) REFERENCES workspaces(id),
  ALTER COLUMN workspace_id SET DEFAULT '00000000-0000-4000-8000-000000000001',
  ALTER COLUMN workspace_id SET NOT NULL;

CREATE INDEX projects_workspace_idx ON projects(workspace_id, id);

COMMIT;
