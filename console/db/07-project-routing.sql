BEGIN;
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS routing_models jsonb
    CHECK (jsonb_typeof(routing_models) = 'array' AND jsonb_array_length(routing_models) > 0);
COMMIT;
