import { EventEmitter } from 'events';
import { SQLiteAdapter } from '../storage/SQLiteAdapter';
import { getRetryDelay }     from '../retry/RetryStrategy';
import { smartRetryDecision } from '../retry/SmartRetry';
import { shortId }           from '../utils/id';
import { createLogger }      from '../utils/logger';
import type { Job } from '../types/Job';
import type { WorkerOptions, ResolvedWorkerOptions } from '../types/WorkerOptions';

// ─────────────────────────────────────────────────────────────────────────────
// Processor function type — what you pass to the Worker constructor
// ─────────────────────────────────────────────────────────────────────────────

export type Processor<TData = unknown, TResult = unknown> = (
  job: Job<TData>
) => Promise<TResult>;

// ─────────────────────────────────────────────────────────────────────────────
// Worker — pulls jobs from SQLite and executes them
//
// Design decisions:
//  1. Polling over push-notifications: SQLite has no pub/sub. Polling with a
//     short interval (default 500 ms) is perfectly fine for most workloads and
//     keeps the implementation dependency-free.
//  2. Atomic claim: the `claimJobs` SQL UPDATE … WHERE id IN (SELECT …) is
//     atomic in SQLite's serialised write mode. Two Workers in the same or
//     different processes cannot claim the same job.
//  3. Stall recovery: Jobs stuck as 'active' beyond `lockDuration` are
//     automatically returned to 'waiting'. This handles process crashes.
// ─────────────────────────────────────────────────────────────────────────────

export class Worker<TData = unknown, TResult = unknown> extends EventEmitter {
  /** Queue name this worker consumes. */
  readonly queueName: string;

  /** Stable identifier for this worker instance. */
  readonly workerId: string;

  private processor: Processor<TData, TResult>;
  private storage: SQLiteAdapter;
  private opts: ResolvedWorkerOptions;
  private log: ReturnType<typeof createLogger>;

  private running = false;
  private closing = false;

  /** Active job IDs currently being processed. */
  private activeJobs = new Map<string, { job: Job; abortCtrl: AbortController }>();

  private pollTimer: NodeJS.Timeout | null = null;
  private stalledTimer: NodeJS.Timeout | null = null;

  constructor(
    queueName: string,
    processor: Processor<TData, TResult>,
    options: WorkerOptions = {}
  ) {
    super();

    if (!queueName?.trim()) {
      throw new TypeError('[queue-bull] Worker queueName must be a non-empty string');
    }

    this.queueName  = queueName.trim();
    this.workerId   = `worker-${process.pid}-${shortId()}`;
    this.processor  = processor;

    this.opts = {
      concurrency:     options.concurrency     ?? 1,
      dbPath:          options.dbPath          ?? './queue-bull.db',
      pollInterval:    options.pollInterval     ?? 500,
      lockDuration:    options.lockDuration     ?? 30_000,
      stalledInterval: options.stalledInterval  ?? 15_000,
      jobNameFilter:   options.jobNameFilter    ?? undefined,
      verbose:         options.verbose          ?? false,
      drainTimeout:    options.drainTimeout     ?? 5_000,
    } as ResolvedWorkerOptions;

    this.log = createLogger(`Worker:${this.queueName}:${this.workerId}`, this.opts.verbose);
    this.storage = new SQLiteAdapter(this.opts.dbPath, this.opts.verbose);

    this.start();
  }

  // ── Startup ─────────────────────────────────────────────────────────────────

  private start(): void {
    this.running = true;
    this.log.info(`Worker started (concurrency=${this.opts.concurrency})`);

    // Kick off the first tick without waiting for the first interval
    setImmediate(() => { void this.tick(); });

    this.pollTimer = setInterval(() => { void this.tick(); }, this.opts.pollInterval);
    this.stalledTimer = setInterval(
      () => { this.recoverStalledJobs(); },
      this.opts.stalledInterval
    );

    // Don't prevent process exit if the app forgets to call close()
    this.pollTimer.unref();
    this.stalledTimer.unref();
  }

  // ── Main polling tick ───────────────────────────────────────────────────────

  private async tick(): Promise<void> {
    if (!this.running || this.closing) return;

    const slots = this.opts.concurrency - this.activeJobs.size;
    if (slots <= 0) return;

    let jobs: Job[];
    try {
      jobs = this.storage.claimJobs(this.queueName, slots, this.workerId, Date.now());
    } catch (err) {
      this.log.error('Failed to claim jobs', err);
      this.emit('worker:error', err instanceof Error ? err : new Error(String(err)));
      return;
    }

    // Apply optional job-name filter
    const filter = this.opts.jobNameFilter;
    if (filter) {
      const names = Array.isArray(filter) ? filter : [filter];
      jobs = jobs.filter((j) => names.includes(j.name));
    }

    if (jobs.length === 0) return;

    this.log.debug(`Claimed ${jobs.length} job(s)`);

    // Run all claimed jobs concurrently (up to concurrency limit)
    await Promise.allSettled(
      jobs.map((job) => this.processJob(job as Job<TData>))
    );
  }

  // ── Individual job execution ────────────────────────────────────────────────

  private async processJob(job: Job<TData>): Promise<void> {
    const abortCtrl = new AbortController();
    this.activeJobs.set(job.id, { job, abortCtrl });

    // Patch in helper methods so the processor can call them
    this.patchJobHelpers(job);

    this.log.debug(`Starting job ${job.id} (${job.name}), attempt ${job.attempts + 1}`);
    this.emit('job:active', job);

    try {
      const result = await this.processor(job);
      this.handleSuccess(job, result as TResult);
    } catch (rawErr) {
      const err = rawErr instanceof Error ? rawErr : new Error(String(rawErr));
      this.handleFailure(job, err);
    } finally {
      this.activeJobs.delete(job.id);
    }
  }

  private handleSuccess(job: Job<TData>, result: TResult): void {
    try {
      this.storage.markCompleted(job.id, JSON.stringify(result ?? null));
    } catch (storageErr) {
      this.log.error(`Failed to persist completion for job ${job.id}`, storageErr);
    }

    this.log.debug(`Job ${job.id} completed`);
    this.emit('job:completed', job, result);
  }

  private handleFailure(job: Job<TData>, err: Error): void {
    const newAttempts = job.attempts + 1;

    // Use SmartRetry if strategy is 'smart', otherwise regular dispatch
    if (job.retryStrategy === 'smart') {
      const decision = smartRetryDecision(err, newAttempts, job.maxAttempts, job.retryDelay);

      if (!decision.shouldRetry) {
        this.markPermanentlyFailed(job, err);
        return;
      }

      this.log.debug(`SmartRetry for ${job.id}: ${decision.reason}`);
      this.storage.markForRetry(
        job.id, newAttempts, err.message, err.stack ?? '', Date.now() + decision.delay
      );
      this.emit('job:retrying', job, err, decision.delay);
      return;
    }

    if (newAttempts >= job.maxAttempts) {
      this.markPermanentlyFailed(job, err);
    } else {
      const delay = getRetryDelay(job.retryStrategy, newAttempts, job.retryDelay);
      this.log.debug(`Scheduling retry for ${job.id} in ${delay}ms`);
      // If delay=0 (strategy 'none'), put directly back to 'waiting'
      if (delay === 0) {
        this.storage.rawDb.prepare(
          `UPDATE jobs SET status='waiting', attempts=?, last_error=?, error_stack=?,
           delayed_until=NULL, updated_at=?, worker_id=NULL WHERE id=?`
        ).run(newAttempts, err.message, err.stack ?? '', Date.now(), job.id);
      } else {
        this.storage.markForRetry(
          job.id, newAttempts, err.message, err.stack ?? '', Date.now() + delay
        );
      }
      this.emit('job:retrying', job, err, delay);
    }
  }

  private markPermanentlyFailed(job: Job<TData>, err: Error): void {
    try {
      this.storage.markFailed(job.id, err.message, err.stack ?? '');
    } catch (storageErr) {
      this.log.error(`Failed to persist failure for job ${job.id}`, storageErr);
    }

    this.log.warn(`Job ${job.id} permanently failed: ${err.message}`);
    this.emit('job:failed', job, err);
  }

  // ── In-processor helpers ────────────────────────────────────────────────────

  /**
   * Attach live updateProgress / log / discard methods to the job object
   * before handing it to the user-supplied processor.
   */
  private patchJobHelpers(job: Job<TData>): void {
    job.updateProgress = (progress: number) => {
      this.storage.recordProgress(job.id, progress);
      this.emit('job:progress', job, progress);
    };

    job.log = (message: string) => {
      this.storage.recordLog(job.id, message);
      this.emit('job:log', job, message);
    };

    job.discard = () => {
      this.storage.markDiscarded(job.id);
      this.log.warn(`Job ${job.id} discarded by processor`);
      // Throw to abort the processor execution
      throw new DiscardError('Job explicitly discarded by processor');
    };
  }

  // ── Stall recovery ──────────────────────────────────────────────────────────

  /**
   * Find jobs that have been 'active' longer than `lockDuration` ms.
   * These are jobs whose worker process died before completing them.
   * Reset them to 'waiting' so they get picked up again.
   *
   * This is the core mechanism that guarantees "at-least-once" delivery.
   */
  private recoverStalledJobs(): void {
    const threshold = Date.now() - this.opts.lockDuration;
    try {
      const recovered = this.storage.recoverStalledJobs(this.queueName, threshold);
      if (recovered > 0) {
        this.log.warn(`Recovered ${recovered} stalled job(s)`);
        this.emit('stalled:recovered', recovered);
      }
    } catch (err) {
      this.log.error('Error during stall recovery', err);
    }
  }

  // ── Lifecycle ───────────────────────────────────────────────────────────────

  /**
   * Stop the worker.
   *
   * @param force - If `true`, active jobs are abandoned immediately.
   *                If `false` (default), waits up to `drainTimeout` ms for
   *                active jobs to finish before closing.
   */
  async close(force = false): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    this.running = false;

    if (this.pollTimer)    { clearInterval(this.pollTimer);    this.pollTimer    = null; }
    if (this.stalledTimer) { clearInterval(this.stalledTimer); this.stalledTimer = null; }

    if (force) {
      for (const { abortCtrl } of this.activeJobs.values()) {
        abortCtrl.abort();
      }
      this.activeJobs.clear();
    } else {
      // Graceful drain: wait up to drainTimeout for active jobs to finish
      const deadline = Date.now() + this.opts.drainTimeout;
      while (this.activeJobs.size > 0 && Date.now() < deadline) {
        await new Promise<void>((r) => setTimeout(r, 50));
      }
      if (this.activeJobs.size > 0) {
        this.log.warn(
          `Drain timeout reached — ${this.activeJobs.size} job(s) still active`
        );
      }
    }

    this.storage.close();
    this.log.info('Worker closed');
    this.emit('worker:closed');
  }

  // ── Status ──────────────────────────────────────────────────────────────────

  /** Number of jobs currently being processed. */
  get activeCount(): number {
    return this.activeJobs.size;
  }

  /** Whether the worker is still running (not closed). */
  get isRunning(): boolean {
    return this.running;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Internal sentinel error used by job.discard()
// ─────────────────────────────────────────────────────────────────────────────

export class DiscardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DiscardError';
  }
}
