BEGIN;

ALTER TABLE projects
  ADD COLUMN quality_eval_run_id text REFERENCES quality_eval_runs(id),
  ADD COLUMN quality_task_class text CHECK (quality_task_class IN ('instruction_following','tool_selection')),
  ADD CONSTRAINT projects_quality_policy_check CHECK (
    (quality_eval_run_id IS NULL AND quality_task_class IS NULL)
    OR (quality_eval_run_id IS NOT NULL AND quality_task_class IS NOT NULL
        AND routing_models IS NOT NULL AND NOT prioritize_fast_models)
  );

COMMIT;
