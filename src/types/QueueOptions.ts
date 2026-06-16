import type { JobOptions } from './Job';

// ─────────────────────────────────────────────────────────────────────────────
// Options accepted by the Queue constructor
// ─────────────────────────────────────────────────────────────────────────────

export interface QueueOptions {
  /**
   * Filesystem path for the SQLite database file.
   * Default: './queue-bull.db'
   */
  dbPath?: string;

  /**
   * Default options applied to every job added to this queue.
   * Per-job options override these values.
   */
  defaultJobOptions?: Partial<JobOptions>;

  /**
   * Maximum number of completed jobs to keep in the database.
   * Older completed jobs are pruned automatically on each `add()` call.
   * Set to 0 to disable automatic pruning.
   * Default: 1000
   */
  maxCompletedJobs?: number;

  /**
   * Maximum number of failed jobs to keep in the database.
   * Default: 500
   */
  maxFailedJobs?: number;

  /**
   * Enable verbose internal logging for debugging.
   * Default: false
   */
  verbose?: boolean;
}

export type ResolvedQueueOptions = Required<
  Omit<QueueOptions, 'defaultJobOptions'>
> & {
  defaultJobOptions: Required<
    Pick<
      QueueOptions['defaultJobOptions'] & object,
      | 'priority'
      | 'attempts'
      | 'retryStrategy'
      | 'retryDelay'
      | 'removeOnComplete'
      | 'removeOnFail'
    >
  >;
};
