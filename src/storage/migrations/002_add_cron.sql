-- ─────────────────────────────────────────────────────────────────────────────
-- Migration 002: Cron / scheduled job support
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS scheduled_jobs (
  id          TEXT    PRIMARY KEY,
  queue_name  TEXT    NOT NULL,
  job_name    TEXT    NOT NULL,              -- job type to enqueue
  cron        TEXT    NOT NULL,              -- cron expression: "*/5 * * * *"
  data        TEXT    NOT NULL DEFAULT '{}', -- JSON template payload
  opts        TEXT    NOT NULL DEFAULT '{}', -- JSON JobOptions template
  enabled     INTEGER NOT NULL DEFAULT 1,
  last_run    INTEGER,                       -- epoch ms of last enqueue
  next_run    INTEGER NOT NULL,              -- epoch ms of next enqueue
  run_count   INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sched_enabled_next
  ON scheduled_jobs(enabled, next_run)
  WHERE enabled = 1;

CREATE INDEX IF NOT EXISTS idx_sched_queue
  ON scheduled_jobs(queue_name);

-- Track which scheduled template produced each job instance
ALTER TABLE jobs ADD COLUMN scheduled_id TEXT;

CREATE INDEX IF NOT EXISTS idx_jobs_scheduled_id
  ON jobs(scheduled_id)
  WHERE scheduled_id IS NOT NULL;

INSERT OR IGNORE INTO schema_migrations (version, applied_at)
VALUES (2, unixepoch() * 1000);
