BEGIN;

CREATE TABLE quality_eval_suites (
  version text PRIMARY KEY,
  fingerprint text NOT NULL
);

CREATE TABLE quality_eval_runs (
  id text PRIMARY KEY,
  suite_version text NOT NULL REFERENCES quality_eval_suites(version),
  evaluated_at timestamptz NOT NULL,
  UNIQUE (id, suite_version)
);
CREATE INDEX quality_eval_runs_version_time_idx
  ON quality_eval_runs(suite_version, evaluated_at DESC, id);

CREATE TABLE quality_eval_cases (
  suite_version text NOT NULL REFERENCES quality_eval_suites(version),
  case_id text NOT NULL,
  split text NOT NULL CHECK (split IN ('train', 'holdout')),
  task_class text NOT NULL CHECK (task_class IN ('structured_correctness', 'instruction_following', 'tool_selection')),
  PRIMARY KEY (suite_version, case_id)
);

CREATE TABLE quality_eval_results (
  run_id text NOT NULL,
  suite_version text NOT NULL,
  provider text NOT NULL,
  model text NOT NULL,
  case_id text NOT NULL,
  completed boolean NOT NULL,
  passed boolean NOT NULL CHECK (NOT passed OR completed),
  latency_ms integer CHECK (latency_ms >= 0),
  PRIMARY KEY (run_id, provider, model, case_id),
  FOREIGN KEY (run_id, suite_version) REFERENCES quality_eval_runs(id, suite_version) ON DELETE CASCADE,
  FOREIGN KEY (suite_version, case_id) REFERENCES quality_eval_cases(suite_version, case_id)
);

CREATE VIEW quality_eval_scores AS
SELECT r.id AS run_id, r.suite_version, r.evaluated_at, c.split, c.task_class, x.provider, x.model,
       count(*)::integer AS sample_count,
       count(*) FILTER (WHERE x.passed)::integer AS pass_count,
       count(*) FILTER (WHERE x.completed)::integer AS completion_count,
       count(*) FILTER (WHERE x.passed)::double precision / count(*) AS score,
       percentile_cont(0.9) WITHIN GROUP (ORDER BY x.latency_ms)
         FILTER (WHERE x.completed) AS p90_ms
FROM quality_eval_runs r
JOIN quality_eval_results x ON x.run_id=r.id
JOIN quality_eval_cases c ON c.suite_version=r.suite_version AND c.case_id=x.case_id
GROUP BY r.id, c.split, c.task_class, x.provider, x.model;

COMMIT;
