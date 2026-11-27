BEGIN;

ALTER TABLE calls
  ADD UNIQUE (id, project_id, workspace_id),
  ADD COLUMN queue_delay_ms integer,
  ADD COLUMN worker_inference_ms integer;

CREATE TABLE inference_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  call_id uuid NOT NULL UNIQUE,
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  deployment text,
  payload json,
  state text NOT NULL DEFAULT 'queued'
    CHECK (state IN ('queued','running','succeeded','failed','canceled','expired')),
  attempts integer NOT NULL DEFAULT 0,
  lease_epoch bigint NOT NULL DEFAULT 0,
  lease_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  deadline_at timestamptz NOT NULL,
  started_at timestamptz,
  finished_at timestamptz,
  queue_delay_ms integer,
  inference_ms integer,
  result json,
  error json,
  FOREIGN KEY (call_id, project_id, workspace_id) REFERENCES calls(id, project_id, workspace_id) ON DELETE CASCADE
);

CREATE INDEX inference_jobs_claim_idx ON inference_jobs(created_at,id)
  WHERE state IN ('queued','running');
CREATE INDEX inference_jobs_cleanup_idx ON inference_jobs(finished_at)
  WHERE finished_at IS NOT NULL;

CREATE VIEW inference_queue_metrics AS
SELECT workspace_id, project_id, count(*) AS queue_depth,
  floor(extract(epoch FROM clock_timestamp()-min(created_at))*1000)::bigint AS oldest_queued_age_ms
FROM inference_jobs
WHERE deadline_at>clock_timestamp()
  AND (state='queued' OR (state='running' AND lease_expires_at<=clock_timestamp() AND attempts<3))
GROUP BY workspace_id, project_id;

COMMIT;
