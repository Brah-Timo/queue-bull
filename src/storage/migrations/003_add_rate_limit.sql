-- ─────────────────────────────────────────────────────────────────────────────
-- Migration 003: Rate-limiting support (Pro)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS rate_limits (
  queue_name TEXT    PRIMARY KEY,
  max_jobs   INTEGER NOT NULL,              -- max jobs per window
  window_ms  INTEGER NOT NULL,              -- window duration in ms
  updated_at INTEGER NOT NULL
);

-- Sliding window counters (one row per bucket start)
CREATE TABLE IF NOT EXISTS rate_limit_buckets (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  queue_name TEXT    NOT NULL,
  bucket_at  INTEGER NOT NULL,             -- epoch ms of bucket start
  count      INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_rl_buckets_queue_time
  ON rate_limit_buckets(queue_name, bucket_at DESC);

INSERT OR IGNORE INTO schema_migrations (version, applied_at)
VALUES (3, unixepoch() * 1000);
