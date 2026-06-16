import { EventEmitter } from 'events';
import { SQLiteAdapter } from '../storage/SQLiteAdapter';
import { generateId } from '../utils/id';
import { createLogger } from '../utils/logger';
import type { Job, JobOptions, JobStatus, JobRow } from '../types/Job';
import type { QueueOptions, ResolvedQueueOptions } from '../types/QueueOptions';

// ─────────────────────────────────────────────────────────────────────────────
// Queue — the primary API surface for producing jobs
//
// A Queue is a named channel for a specific type of work. You create as many
// queues as you need, each backed by the same SQLite file.
// ─────────────────────────────────────────────────────────────────────────────

export class Queue extends EventEmitter {
  /** Unique name for this queue. */
  readonly name: string;

  /** Resolved options including all defaults. */
  private opts: ResolvedQueueOptions;

  /** Shared SQLite adapter (one DB file, many queues). */
  private storage: SQLiteAdapter;

  private log: ReturnType<typeof createLogger>;

  constructor(name: string, options: QueueOptions = {}) {
    super();

    if (!name || typeof name !== 'string' || name.trim() === '') {
      throw new TypeError('[queue-bull] Queue name must be a non-empty string');
    }

    this.name = name.trim();
    this.log = createLogger(`Queue:${this.name}`, options.verbose);

    this.opts = {
      dbPath:           options.dbPath          ?? './queue-bull.db',
      maxCompletedJobs: options.maxCompletedJobs ?? 1_000,
      maxFailedJobs:    options.maxFailedJobs    ?? 500,
      verbose:          options.verbose          ?? false,
      defaultJobOptions: {
        priority:        0,
        attempts:        3,
        retryStrategy:   'exponential',
        retryDelay:      1_000,
        removeOnComplete: false,
        removeOnFail:     false,
        ...options.defaultJobOptions,
      },
    };

    this.storage = new SQLiteAdapter(this.opts.dbPath, this.opts.verbose);
    this.storage.ensureQueue(this.name);

    this.log.info('Queue initialised');
  }

  // ── Job producers ──────────────────────────────────────────────────────────

  /**
   * Enqueue a single job.
   *
   * The job is written to SQLite **before** this Promise resolves, so you
   * will never lose it even if the process crashes immediately after.
   *
   * @param jobName - Job type identifier (e.g. 'sendEmail')
   * @param data    - Arbitrary serialisable payload
   * @param opts    - Per-job options (override queue defaults)
   * @returns       The persisted Job object
   *
   * @example
   * const job = await queue.add('sendEmail', { to: 'user@example.com' });
   * console.log(job.id, job.status); // 'waiting'
   */
  async add<TData = unknown>(
    jobName: string,
    data: TData,
    opts: JobOptions = {}
  ): Promise<Job<TData>> {
    const merged = this.mergeOpts(opts);
    const now = Date.now();
    const id = merged.jobId ?? generateId();

    const status: JobStatus = merged.delay && merged.delay > 0 ? 'delayed' : 'waiting';

    const job = this.storage.insertJob({
      id,
      queueName:        this.name,
      name:             jobName,
      data:             JSON.stringify(data),
      status,
      priority:         merged.priority ?? 0,
      attempts:         0,
      maxAttempts:      merged.attempts ?? 3,
      retryStrategy:    merged.retryStrategy ?? 'exponential',
      retryDelay:       merged.retryDelay ?? 1_000,
      createdAt:        now,
      updatedAt:        now,
      delayedUntil:     merged.delay ? now + merged.delay : null,
      groupId:          merged.groupId  ?? null,
      parentId:         merged.parentId ?? null,
      ttl:              merged.ttl ?? null,
      removeOnComplete: merged.removeOnComplete ? 1 : 0,
      removeOnFail:     merged.removeOnFail     ? 1 : 0,
    });

    this.log.debug(`Job added: ${id} (${jobName})`, { status });
    this.emit('job:added', job);
    this.maybeAutoPrune();

    return job as Job<TData>;
  }

  /**
   * Enqueue multiple jobs in a single atomic SQLite transaction.
   * Dramatically faster than calling `add()` in a loop.
   *
   * @example
   * await queue.addBulk([
   *   { name: 'sendEmail', data: { to: 'a@b.com' } },
   *   { name: 'sendEmail', data: { to: 'c@d.com' }, opts: { priority: 10 } },
   * ]);
   */
  async addBulk<TData = unknown>(
    jobs: Array<{ name: string; data: TData; opts?: JobOptions }>
  ): Promise<Job<TData>[]> {
    const now = Date.now();

    const rows = jobs.map(({ name, data, opts = {} }) => {
      const merged = this.mergeOpts(opts);
      const status: JobStatus = merged.delay && merged.delay > 0 ? 'delayed' : 'waiting';
      return {
        id:               merged.jobId ?? generateId(),
        queueName:        this.name,
        name,
        data:             JSON.stringify(data),
        status,
        priority:         merged.priority ?? 0,
        attempts:         0,
        maxAttempts:      merged.attempts ?? 3,
        retryStrategy:    merged.retryStrategy ?? 'exponential',
        retryDelay:       merged.retryDelay ?? 1_000,
        createdAt:        now,
        updatedAt:        now,
        delayedUntil:     merged.delay ? now + merged.delay : null,
        groupId:          merged.groupId  ?? null,
        parentId:         merged.parentId ?? null,
        ttl:              merged.ttl ?? null,
        removeOnComplete: merged.removeOnComplete ? 1 : 0,
        removeOnFail:     merged.removeOnFail     ? 1 : 0,
      };
    });

    const inserted = this.storage.insertJobsBulk(rows);
    this.log.debug(`Bulk added ${inserted.length} jobs`);
    this.emit('jobs:added', inserted);
    this.maybeAutoPrune();

    return inserted as Job<TData>[];
  }

  // ── Job queries ────────────────────────────────────────────────────────────

  /**
   * Fetch a single job by its ID.
   * Returns `null` if the job does not exist or has been auto-removed.
   */
  async getJob(jobId: string): Promise<Job | null> {
    return this.storage.getJobById(jobId);
  }

  /**
   * Return aggregated counts for all status types in this queue.
   *
   * @example
   * const counts = await queue.getJobCounts();
   * // { waiting: 12, active: 2, completed: 450, failed: 3, delayed: 5 }
   */
  async getJobCounts(): Promise<Record<string, number>> {
    return this.storage.getJobCounts(this.name);
  }

  /**
   * Return a paginated list of jobs in a given state.
   *
   * @param status - Lifecycle state to filter by
   * @param start  - Zero-based offset (default 0)
   * @param end    - Exclusive upper bound — returns (end - start) items (default 100)
   */
  async getJobs(status: JobStatus, start = 0, end = 100): Promise<Job[]> {
    return this.storage.getJobsByStatus(this.name, status, start, end - start);
  }

  /**
   * Get jobs by group ID.
   */
  async getJobsByGroup(groupId: string): Promise<Job[]> {
    const rows = this.storage.rawDb.prepare(`
      SELECT * FROM jobs WHERE queue_name = ? AND group_id = ?
      ORDER BY created_at ASC
    `).all(this.name, groupId) as JobRow[];

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return rows.map((r) => (this.storage as any).rowToJob(r) as Job);
  }

  // ── Queue control ──────────────────────────────────────────────────────────

  /**
   * Pause the queue — workers will stop picking up new jobs.
   * In-flight jobs continue to completion.
   */
  async pause(): Promise<void> {
    this.storage.setQueuePaused(this.name, true);
    this.log.info('Queue paused');
    this.emit('queue:paused');
  }

  /**
   * Resume a paused queue.
   */
  async resume(): Promise<void> {
    this.storage.setQueuePaused(this.name, false);
    this.log.info('Queue resumed');
    this.emit('queue:resumed');
  }

  /** Returns true if the queue is currently paused. */
  async isPaused(): Promise<boolean> {
    return this.storage.isQueuePaused(this.name);
  }

  /**
   * Clean up old jobs.
   *
   * @param grace  - Only remove jobs older than `grace` ms
   * @param limit  - Maximum number of jobs to remove per call
   * @param status - Which status to target (default: 'completed')
   * @returns Number of deleted jobs
   */
  async clean(
    grace: number,
    limit: number,
    status: 'completed' | 'failed' = 'completed'
  ): Promise<number> {
    const before = Date.now() - grace;
    const removed = this.storage.deleteJobsByStatus(this.name, status, before, limit);
    this.log.debug(`Cleaned ${removed} ${status} jobs`);
    return removed;
  }

  /**
   * Permanently delete the queue and ALL its jobs from the database.
   * This operation is irreversible.
   */
  async obliterate(): Promise<void> {
    this.storage.deleteQueue(this.name);
    this.log.warn('Queue obliterated — all jobs deleted');
    this.emit('queue:obliterated');
  }

  /**
   * Retry a specific failed job immediately by resetting it to 'waiting'.
   */
  async retryJob(jobId: string): Promise<Job | null> {
    const job = await this.getJob(jobId);
    if (!job || job.status !== 'failed') return null;

    this.storage.rawDb.prepare(`
      UPDATE jobs
      SET status = 'waiting', attempts = 0, last_error = NULL,
          error_stack = NULL, failed_at = NULL, updated_at = ?
      WHERE id = ?
    `).run(Date.now(), jobId);

    return this.getJob(jobId);
  }

  /**
   * Remove a specific job by ID regardless of its status.
   */
  async removeJob(jobId: string): Promise<void> {
    this.storage.deleteJob(jobId);
  }

  /**
   * Drain the queue — wait until all 'waiting' and 'active' jobs are done.
   * Polls every `pollInterval` ms.
   */
  async drain(pollInterval = 500): Promise<void> {
    return new Promise((resolve) => {
      const check = async () => {
        const counts = await this.getJobCounts();
        if ((counts['waiting'] ?? 0) + (counts['active'] ?? 0) === 0) {
          resolve();
        } else {
          setTimeout(check, pollInterval);
        }
      };
      void check();
    });
  }

  /**
   * Close the database connection gracefully.
   * Call this during application shutdown.
   */
  async close(): Promise<void> {
    this.storage.close();
    this.log.info('Queue closed');
    this.emit('queue:closed');
  }

  // ── Internals ──────────────────────────────────────────────────────────────

  /**
   * Merge per-call options with queue defaults.
   */
  private mergeOpts(opts: JobOptions): JobOptions & typeof this.opts.defaultJobOptions {
    return { ...this.opts.defaultJobOptions, ...opts };
  }

  /**
   * Opportunistic auto-pruning to keep the database lean.
   * Runs synchronously but only if we're over the configured limits.
   */
  private maybeAutoPrune(): void {
    const counts = this.storage.getJobCounts(this.name);

    if (
      this.opts.maxCompletedJobs > 0 &&
      (counts['completed'] ?? 0) > this.opts.maxCompletedJobs
    ) {
      this.storage.pruneCompleted(this.name, this.opts.maxCompletedJobs);
    }

    if (
      this.opts.maxFailedJobs > 0 &&
      (counts['failed'] ?? 0) > this.opts.maxFailedJobs
    ) {
      this.storage.pruneFailed(this.name, this.opts.maxFailedJobs);
    }

    // Always prune TTL-expired jobs
    this.storage.pruneExpired();
  }

  /** Expose storage for Worker (same-process sharing). */
  get _storage(): SQLiteAdapter {
    return this.storage;
  }
}
