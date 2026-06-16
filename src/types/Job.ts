// ─────────────────────────────────────────────────────────────────────────────
// Job types — the fundamental data contracts of queue-bull
// ─────────────────────────────────────────────────────────────────────────────

export type JobStatus =
  | 'waiting'
  | 'active'
  | 'completed'
  | 'failed'
  | 'delayed'
  | 'paused';

export type RetryStrategy = 'exponential' | 'linear' | 'none' | 'smart';

// ─── Per-job options passed to queue.add() ───────────────────────────────────

export interface JobOptions {
  /**
   * Job priority — higher number means processed first.
   * Default: 0
   */
  priority?: number;

  /**
   * Maximum number of retry attempts before marking as permanently failed.
   * Default: 3
   */
  attempts?: number;

  /**
   * Delay before first execution, in milliseconds.
   * Default: 0 (immediate)
   */
  delay?: number;

  /**
   * Retry backoff strategy.
   * - 'exponential': delay * 2^attempt + jitter (default)
   * - 'linear':      delay * attempt (fixed increment)
   * - 'none':        retry immediately without waiting
   * - 'smart':       Pro — analyses error type and picks strategy automatically
   * Default: 'exponential'
   */
  retryStrategy?: RetryStrategy;

  /**
   * Base delay between retries in milliseconds.
   * Default: 1000
   */
  retryDelay?: number;

  /**
   * Logical group ID to correlate related jobs.
   */
  groupId?: string;

  /**
   * Parent job ID — used for job chaining.
   */
  parentId?: string;

  /**
   * Time-to-live for the job result in milliseconds.
   * After expiry the job row can be cleaned automatically.
   */
  ttl?: number;

  /**
   * Custom job ID instead of auto-generated UUID.
   * Useful for idempotency checks — re-adding the same jobId is a no-op.
   */
  jobId?: string;

  /**
   * Remove the job from the database automatically after it completes
   * successfully.
   * Default: false
   */
  removeOnComplete?: boolean;

  /**
   * Remove the job from the database automatically after it fails
   * permanently (exhausted all attempts).
   * Default: false
   */
  removeOnFail?: boolean;
}

// ─── The live Job object returned to callers and processors ──────────────────

export interface Job<TData = unknown, TResult = unknown> {
  /** Unique job identifier (UUID v4 or user-supplied). */
  readonly id: string;

  /** Name of the queue this job belongs to. */
  readonly queueName: string;

  /**
   * Job type / handler name (e.g. 'sendEmail', 'resizeImage').
   * Workers use this to route to the correct processor.
   */
  readonly name: string;

  /** Arbitrary payload supplied by the caller. */
  readonly data: TData;

  /** Current lifecycle state. */
  status: JobStatus;

  /** Number of processing attempts made so far. */
  attempts: number;

  /** Hard cap on how many attempts are allowed. */
  maxAttempts: number;

  /** Scheduling priority (higher = earlier). */
  priority: number;

  /** Error message from the most recent failed attempt. */
  lastError?: string;

  /** Full stack trace from the most recent failure. */
  errorStack?: string;

  /** Return value of the last successful processor invocation. */
  result?: TResult;

  /** Active retry strategy for this job. */
  retryStrategy: RetryStrategy;

  /** Base retry delay in milliseconds. */
  retryDelay: number;

  /** Worker instance ID that is currently processing this job. */
  workerId?: string;

  /** Logical group identifier. */
  groupId?: string;

  /** Parent job identifier (for chaining). */
  parentId?: string;

  /** Time-to-live in milliseconds. */
  ttl?: number;

  // ── Timestamps ──────────────────────────────────────────────────────────────

  /** When the job was first enqueued. */
  readonly createdAt: Date;

  /** Last time the job row was modified. */
  updatedAt: Date;

  /** When the job became eligible for processing (delayed jobs). */
  delayedUntil?: Date;

  /** When a worker picked up the job. */
  startedAt?: Date;

  /** When the job completed successfully. */
  completedAt?: Date;

  /** When the job was permanently marked as failed. */
  failedAt?: Date;

  // ── In-processor helpers ────────────────────────────────────────────────────

  /**
   * Report percentage-based progress (0–100).
   * Fires a `job:progress` event on the QueueEvents bus.
   */
  updateProgress(progress: number): void;

  /**
   * Append a log line to the job's audit trail stored in job_events.
   */
  log(message: string): void;

  /**
   * Discard the job immediately — it will be marked 'failed' without retrying,
   * regardless of remaining attempts.
   */
  discard(): void;
}

// ─── Minimal shape stored in SQLite rows ─────────────────────────────────────

export interface JobRow {
  id: string;
  queue_name: string;
  name: string;
  data: string;
  status: JobStatus;
  priority: number;
  attempts: number;
  max_attempts: number;
  retry_strategy: RetryStrategy;
  retry_delay: number;
  last_error: string | null;
  error_stack: string | null;
  result: string | null;
  worker_id: string | null;
  group_id: string | null;
  parent_id: string | null;
  ttl: number | null;
  expires_at: number | null;
  created_at: number;
  updated_at: number;
  delayed_until: number | null;
  started_at: number | null;
  completed_at: number | null;
  failed_at: number | null;
  remove_on_complete: number;
  remove_on_fail: number;
}
