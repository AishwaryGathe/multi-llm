BEGIN;
ALTER TABLE inference_settings
  ADD COLUMN IF NOT EXISTS prioritize_fast_chat boolean NOT NULL DEFAULT false;

ALTER TABLE call_attempts
  ADD COLUMN IF NOT EXISTS traffic_kind text
    CHECK (traffic_kind IN ('console_chat','product_stream','product_completion')),
  ADD COLUMN IF NOT EXISTS client_cancelled boolean NOT NULL DEFAULT false;

-- The existing console chat route already uses streaming.
UPDATE call_attempts a SET traffic_kind='console_chat'
FROM calls c
WHERE c.id=a.call_id AND c.source='chat' AND a.traffic_kind IS NULL
  AND a.started_at >= now()-interval '24 hours'
  AND (a.first_text_ms IS NOT NULL OR a.timeout_kind IS NOT NULL);

CREATE INDEX IF NOT EXISTS call_attempts_performance_recent
  ON call_attempts(traffic_kind,started_at DESC)
  WHERE outcome IN ('succeeded','failed') AND NOT client_cancelled;
COMMIT;
