-- ─────────────────────────────────────────────────────────────────────────────
-- Migration 001: Initial schema
-- ─────────────────────────────────────────────────────────────────────────────

-- WAL mode: allows concurrent reads alongside writes
-- Boosts throughput from ~1,000 ops/s to 50,000+ ops/s
PRAGMA journal_mode = WAL;
PRAGMA synchronous  = NORMAL;
PRAGMA temp_store   = MEMORY;
PRAGMA mmap_size    = 268435456;  -- 256 MB memory-mapped I/O
PRAGMA foreign_keys = ON;
PRAGMA cache_size   = -8000;      -- 8 MB page cache

-- ─── Queue registry ──────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS queues (
  name        TEXT    PRIMARY KEY,
  paused      INTEGER NOT NULL DEFAULT 0,   -- 1 = paused
  created_at  INTEGER NOT NULL,
  settings    TEXT                           -- JSON for future extensions
);

-- ─── Main jobs table ─────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS jobs (
  -- Identity
  id          TEXT    PRIMARY KEY,           -- UUID v4 or user-supplied
  queue_name  TEXT    NOT NULL
              REFERENCES queues(name) ON DELETE CASCADE,
  name        TEXT    NOT NULL,              -- job type, e.g. 'sendEmail'
  data        TEXT    NOT NULL,              -- JSON-serialised payload

  -- Lifecycle
  status      TEXT    NOT NULL DEFAULT 'waiting',
                                             -- waiting|active|completed|failed|delayed|paused

  -- Scheduling
  priority    INTEGER NOT NULL DEFAULT 0,   -- higher = processed first
  delayed_until INTEGER,                    -- epoch ms — eligible-at for delayed jobs

  -- Retry
  attempts    INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  retry_strategy TEXT  NOT NULL DEFAULT 'exponential',
  retry_delay    INTEGER NOT NULL DEFAULT 1000, -- base delay ms

  -- Error tracking
  last_error  TEXT,
  error_stack TEXT,

  -- Result
  result      TEXT,                          -- JSON-serialised return value

  -- Worker ownership
  worker_id   TEXT,                          -- which worker is processing this

  -- Grouping / chaining
  group_id    TEXT,
  parent_id   TEXT,

  -- TTL / auto-cleanup
  ttl         INTEGER,                       -- ms after creation before expiry
  expires_at  INTEGER,                       -- computed: created_at + ttl

  -- Auto-remove flags
  remove_on_complete INTEGER NOT NULL DEFAULT 0,
  remove_on_fail     INTEGER NOT NULL DEFAULT 0,

  -- Timestamps (epoch ms)
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  started_at   INTEGER,
  completed_at INTEGER,
  failed_at    INTEGER
);

-- ─── Performance indexes ─────────────────────────────────────────────────────

-- Primary lookup: pick next job for a given queue
CREATE INDEX IF NOT EXISTS idx_jobs_queue_status_priority
  ON jobs(queue_name, status, priority DESC, created_at ASC);

-- Scheduler: delayed jobs becoming eligible
CREATE INDEX IF NOT EXISTS idx_jobs_delayed
  ON jobs(status, delayed_until)
  WHERE status = 'delayed';

-- Stall detector: active jobs that may have stalled
CREATE INDEX IF NOT EXISTS idx_jobs_active_started
  ON jobs(status, started_at)
  WHERE status = 'active';

-- Worker ownership queries
CREATE INDEX IF NOT EXISTS idx_jobs_worker
  ON jobs(worker_id)
  WHERE worker_id IS NOT NULL;

-- Group / parent lookup
CREATE INDEX IF NOT EXISTS idx_jobs_group
  ON jobs(queue_name, group_id)
  WHERE group_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_jobs_parent
  ON jobs(parent_id)
  WHERE parent_id IS NOT NULL;

-- TTL expiry sweeps
CREATE INDEX IF NOT EXISTS idx_jobs_expires
  ON jobs(expires_at)
  WHERE expires_at IS NOT NULL;

-- ─── Job events (audit trail, progress, logs) ────────────────────────────────

CREATE TABLE IF NOT EXISTS job_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id     TEXT    NOT NULL
             REFERENCES jobs(id) ON DELETE CASCADE,
  event_type TEXT    NOT NULL,
             -- enqueued|started|completed|failed|retrying|progress|log|stalled
  payload    TEXT,                            -- JSON for extra data
  timestamp  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_events_job_id
  ON job_events(job_id);

CREATE INDEX IF NOT EXISTS idx_events_timestamp
  ON job_events(timestamp DESC);

-- ─── Schema version tracking ─────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS schema_migrations (
  version    INTEGER PRIMARY KEY,
  applied_at INTEGER NOT NULL
);

INSERT OR IGNORE INTO schema_migrations (version, applied_at)
VALUES (1, unixepoch() * 1000);
