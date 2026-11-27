BEGIN;

ALTER TABLE inference_settings DROP CONSTRAINT inference_settings_pkey, ADD PRIMARY KEY (workspace_id);
ALTER TABLE provider_credentials DROP CONSTRAINT provider_credentials_pkey, ADD PRIMARY KEY (workspace_id, provider);

ALTER TABLE provider_cooldowns
  ADD COLUMN workspace_id uuid NOT NULL DEFAULT '00000000-0000-4000-8000-000000000001' REFERENCES workspaces(id),
  DROP CONSTRAINT provider_cooldowns_pkey,
  ADD PRIMARY KEY (workspace_id, provider, model);

ALTER TABLE console_sessions ADD COLUMN principal_id text NOT NULL DEFAULT 'admin';

ALTER TABLE projects ADD UNIQUE (id, workspace_id);
ALTER TABLE calls
  ADD COLUMN workspace_id uuid NOT NULL DEFAULT '00000000-0000-4000-8000-000000000001' REFERENCES workspaces(id);
UPDATE calls c SET workspace_id=p.workspace_id FROM projects p
WHERE p.id=c.project_id AND c.workspace_id<>p.workspace_id;
ALTER TABLE calls ADD FOREIGN KEY (project_id, workspace_id) REFERENCES projects(id, workspace_id);
CREATE INDEX calls_workspace_time_idx ON calls(workspace_id, started_at DESC, id DESC);

CREATE FUNCTION protect_workspace_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.role <> 'owner' THEN RETURN NULL; END IF;
  IF TG_OP = 'UPDATE' AND NEW.role = 'owner' AND NEW.workspace_id = OLD.workspace_id THEN
    RETURN NULL;
  END IF;
  -- Serialize competing owner changes. A workspace deletion cascades after
  -- the parent row is gone, so there is no surviving workspace to guard.
  UPDATE workspaces SET name=name WHERE id=OLD.workspace_id;
  IF FOUND AND NOT EXISTS (
    SELECT 1 FROM workspace_memberships
    WHERE workspace_id=OLD.workspace_id AND role='owner'
  ) THEN
    RAISE EXCEPTION 'A workspace must retain an owner' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER workspace_owner_guard AFTER UPDATE OR DELETE ON workspace_memberships
  FOR EACH ROW EXECUTE FUNCTION protect_workspace_owner();

COMMIT;
