// ─────────────────────────────────────────────────────────────────────────────
// Options accepted by the Worker constructor
// ─────────────────────────────────────────────────────────────────────────────

export interface WorkerOptions {
  /**
   * Maximum number of jobs processed in parallel.
   * Default: 1
   */
  concurrency?: number;

  /**
   * Filesystem path for the SQLite database file.
   * Must match the path used by the Queue instance.
   * Default: './queue-bull.db'
   */
  dbPath?: string;

  /**
   * How often (ms) the worker polls the database for new jobs.
   * Lower values reduce latency but increase CPU/disk usage.
   * Default: 500
   */
  pollInterval?: number;

  /**
   * How long (ms) a job can stay 'active' before being considered stalled.
   * Stalled jobs are returned to 'waiting' for re-processing.
   * Set this higher than your longest expected job duration.
   * Default: 30_000 (30 seconds)
   */
  lockDuration?: number;

  /**
   * How often (ms) the worker checks for and recovers stalled jobs.
   * Default: 15_000 (15 seconds)
   */
  stalledInterval?: number;

  /**
   * Optional filter: only process jobs with this name.
   * If omitted, all job names in the queue are processed.
   */
  jobNameFilter?: string | string[];

  /**
   * Enable verbose internal logging for debugging.
   * Default: false
   */
  verbose?: boolean;

  /**
   * Drain timeout in milliseconds — how long `close()` waits for active
   * jobs to finish before giving up.
   * Default: 5000
   */
  drainTimeout?: number;
}

export type ResolvedWorkerOptions = Required<WorkerOptions>;
