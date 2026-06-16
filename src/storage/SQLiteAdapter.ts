import Database from 'better-sqlite3';
import type { Database as BetterDB, Statement } from 'better-sqlite3';
import { runMigrations } from './migrations/index';
import type { Job, JobRow, JobStatus } from '../types/Job';
import { createLogger } from '../utils/logger';

// ─────────────────────────────────────────────────────────────────────────────
// SQLiteAdapter — the entire persistence layer for queue-bull
// All methods are synchronous (better-sqlite3 is sync-only) which keeps the
// event-loop free and avoids unnecessary Promise overhead in the hot path.
// ─────────────────────────────────────────────────────────────────────────────

const log = createLogger('SQLiteAdapter');

export interface InsertJobParams {
  id: string;
  queueName: string;
  name: string;
  data: string;
  status: JobStatus;
  priority: number;
  attempts: number;
  maxAttempts: number;
  retryStrategy: string;
  retryDelay: number;
  createdAt: number;
  updatedAt: number;
  delayedUntil: number | null;
  groupId: string | null;
  parentId: string | null;
  ttl: number | null;
  removeOnComplete: number;
  removeOnFail: number;
  scheduledId?: string | null;
}

// ─── Typed prepared-statement cache ──────────────────────────────────────────

interface Stmts {
  insertJob:          Statement;
  getJobById:         Statement;
  updateJobStatus:    Statement;
  markActive:         Statement;
  markCompleted:      Statement;
  markFailed:         Statement;
  markForRetry:       Statement;
  markDiscarded:      Statement;
  deleteJob:          Statement;
  claimJobs:          Statement;
  getJobsByStatus:    Statement;
  countByStatus:      Statement;
  recoverStalled:     Statement;
  ensureQueue:        Statement;
  setQueuePaused:     Statement;
  isQueuePaused:      Statement;
  deleteJobsByStatus: Statement;
  deleteQueue:        Statement;
  insertEvent:        Statement;
  getEvents:          Statement;
  updateProgress:     Statement;
  insertScheduled:    Statement;
  getScheduledById:   Statement;
  getDueScheduled:    Statement;
  updateScheduledRun: Statement;
  deleteScheduled:    Statement;
  setScheduledEnabled: Statement;
  allScheduled:       Statement;
}

export class SQLiteAdapter {
  private db: BetterDB;
  private stmts!: Stmts;

  constructor(dbPath: string, verbose = false) {
    log['enabled'] = verbose;
    log.info(`Opening database at: ${dbPath}`);

    this.db = new Database(dbPath);

    // ── Tuning PRAGMAs ────────────────────────────────────────────────────
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous  = NORMAL');
    this.db.pragma('temp_store   = MEMORY');
    this.db.pragma('mmap_size    = 268435456');
    this.db.pragma('foreign_keys = ON');
    this.db.pragma('cache_size   = -8000');

    // ── Apply migrations ──────────────────────────────────────────────────
    runMigrations(this.db);

    // ── Prepare all statements once ───────────────────────────────────────
    this.prepare();

    log.info('SQLiteAdapter ready');
  }

  // ── Statement preparation ───────────────────────────────────────────────────

  private prepare(): void {
    this.stmts = {
      // ── Insert ────────────────────────────────────────────────────────────
      insertJob: this.db.prepare(`
        INSERT INTO jobs (
          id, queue_name, name, data, status, priority, attempts,
          max_attempts, retry_strategy, retry_delay,
          created_at, updated_at, delayed_until,
          group_id, parent_id, ttl,
          remove_on_complete, remove_on_fail, scheduled_id
        ) VALUES (
          @id, @queueName, @name, @data, @status, @priority, @attempts,
          @maxAttempts, @retryStrategy, @retryDelay,
          @createdAt, @updatedAt, @delayedUntil,
          @groupId, @parentId, @ttl,
          @removeOnComplete, @removeOnFail, @scheduledId
        )
      `),

      // ── Reads ────────────────────────────────────────────────────────────
      getJobById: this.db.prepare('SELECT * FROM jobs WHERE id = ?'),

      getJobsByStatus: this.db.prepare(`
        SELECT * FROM jobs
        WHERE queue_name = @queueName AND status = @status
        ORDER BY priority DESC, created_at ASC
        LIMIT @limit OFFSET @offset
      `),

      countByStatus: this.db.prepare(`
        SELECT status, COUNT(*) AS count
        FROM jobs
        WHERE queue_name = ?
        GROUP BY status
      `),

      // ── State transitions ────────────────────────────────────────────────

      updateJobStatus: this.db.prepare(`
        UPDATE jobs SET status = @status, updated_at = @now WHERE id = @id
      `),

      /**
       * Atomic claim: moves N waiting jobs to 'active' in one statement.
       * The RETURNING clause gives us the claimed rows without a second query.
       * Uses a subquery to select eligible jobs respecting priority + FIFO.
       */
      claimJobs: this.db.prepare(`
        UPDATE jobs
        SET status     = 'active',
            worker_id  = @workerId,
            started_at = @now,
            updated_at = @now
        WHERE id IN (
          SELECT j.id
          FROM   jobs j
          JOIN   queues q ON q.name = j.queue_name
          WHERE  j.queue_name = @queueName
            AND  j.status IN ('waiting', 'delayed')
            AND  q.paused = 0
            AND  (j.delayed_until IS NULL OR j.delayed_until <= @now)
          ORDER BY j.priority DESC, j.created_at ASC
          LIMIT @limit
        )
        RETURNING *
      `),

      markActive: this.db.prepare(`
        UPDATE jobs
        SET status     = 'active',
            worker_id  = @workerId,
            started_at = @now,
            updated_at = @now
        WHERE id = @id
      `),

      markCompleted: this.db.prepare(`
        UPDATE jobs
        SET status       = 'completed',
            result       = @result,
            completed_at = @now,
            updated_at   = @now,
            worker_id    = NULL
        WHERE id = @id
      `),

      markFailed: this.db.prepare(`
        UPDATE jobs
        SET status      = 'failed',
            last_error  = @error,
            error_stack = @stack,
            failed_at   = @now,
            updated_at  = @now,
            worker_id   = NULL
        WHERE id = @id
      `),

      markForRetry: this.db.prepare(`
        UPDATE jobs
        SET status        = 'delayed',
            attempts      = @attempts,
            last_error    = @error,
            error_stack   = @stack,
            delayed_until = @delayedUntil,
            updated_at    = @now,
            worker_id     = NULL
        WHERE id = @id
      `),

      markDiscarded: this.db.prepare(`
        UPDATE jobs
        SET status      = 'failed',
            last_error  = 'Job discarded by processor',
            failed_at   = @now,
            updated_at  = @now,
            worker_id   = NULL
        WHERE id = @id
      `),

      // ── Progress / logs ──────────────────────────────────────────────────
      updateProgress: this.db.prepare(`
        INSERT INTO job_events (job_id, event_type, payload, timestamp)
        VALUES (@jobId, 'progress', @payload, @now)
      `),

      // ── Delete ───────────────────────────────────────────────────────────
      deleteJob: this.db.prepare('DELETE FROM jobs WHERE id = ?'),

      deleteJobsByStatus: this.db.prepare(`
        DELETE FROM jobs
        WHERE queue_name = @queueName
          AND status     = @status
          AND updated_at < @before
        LIMIT @limit
      `),

      deleteQueue: this.db.prepare('DELETE FROM queues WHERE name = ?'),

      // ── Stall recovery ───────────────────────────────────────────────────
      recoverStalled: this.db.prepare(`
        UPDATE jobs
        SET status     = 'waiting',
            worker_id  = NULL,
            started_at = NULL,
            updated_at = @now
        WHERE queue_name = @queueName
          AND status     = 'active'
          AND started_at < @threshold
      `),

      // ── Queue management ─────────────────────────────────────────────────
      ensureQueue: this.db.prepare(`
        INSERT OR IGNORE INTO queues (name, paused, created_at)
        VALUES (@name, 0, @createdAt)
      `),

      setQueuePaused: this.db.prepare(
        'UPDATE queues SET paused = @paused WHERE name = @name'
      ),

      isQueuePaused: this.db.prepare(
        'SELECT paused FROM queues WHERE name = ?'
      ),

      // ── Event log ────────────────────────────────────────────────────────
      insertEvent: this.db.prepare(`
        INSERT INTO job_events (job_id, event_type, payload, timestamp)
        VALUES (@jobId, @eventType, @payload, @now)
      `),

      getEvents: this.db.prepare(`
        SELECT * FROM job_events
        WHERE job_id = ?
        ORDER BY timestamp ASC
      `),

      // ── Scheduled jobs ───────────────────────────────────────────────────
      insertScheduled: this.db.prepare(`
        INSERT OR REPLACE INTO scheduled_jobs
          (id, queue_name, job_name, cron, data, opts, enabled,
           next_run, run_count, created_at, updated_at)
        VALUES
          (@id, @queueName, @jobName, @cron, @data, @opts, 1,
           @nextRun, 0, @createdAt, @updatedAt)
      `),

      getScheduledById: this.db.prepare(
        'SELECT * FROM scheduled_jobs WHERE id = ?'
      ),

      getDueScheduled: this.db.prepare(`
        SELECT * FROM scheduled_jobs
        WHERE enabled = 1 AND next_run <= @now
        ORDER BY next_run ASC
        LIMIT @limit
      `),

      updateScheduledRun: this.db.prepare(`
        UPDATE scheduled_jobs
        SET last_run   = @lastRun,
            next_run   = @nextRun,
            run_count  = run_count + 1,
            updated_at = @now
        WHERE id = @id
      `),

      deleteScheduled: this.db.prepare(
        'DELETE FROM scheduled_jobs WHERE id = ?'
      ),

      setScheduledEnabled: this.db.prepare(`
        UPDATE scheduled_jobs SET enabled = @enabled, updated_at = @now
        WHERE id = @id
      `),

      allScheduled: this.db.prepare(
        'SELECT * FROM scheduled_jobs WHERE queue_name = ? ORDER BY next_run ASC'
      ),
    };
  }

  // ── Public API ──────────────────────────────────────────────────────────────

  // ── Job insertion ────────────────────────────────────────────────────────────

  insertJob(params: InsertJobParams): Job {
    this.stmts.insertJob.run({
      ...params,
      scheduledId: params.scheduledId ?? null,
    });
    this.stmts.insertEvent.run({
      jobId: params.id,
      eventType: 'enqueued',
      payload: null,
      now: params.createdAt,
    });
    return this.getJobById(params.id)!;
  }

  insertJobsBulk(rows: InsertJobParams[]): Job[] {
    const now = Date.now();
    const insertMany = this.db.transaction((jobs: InsertJobParams[]) =>
      jobs.map((p) => {
        this.stmts.insertJob.run({ ...p, scheduledId: p.scheduledId ?? null });
        this.stmts.insertEvent.run({
          jobId: p.id,
          eventType: 'enqueued',
          payload: null,
          now,
        });
        return this.getJobById(p.id)!;
      })
    );
    return insertMany(rows);
  }

  // ── Reads ────────────────────────────────────────────────────────────────────

  getJobById(id: string): Job | null {
    const row = this.stmts.getJobById.get(id) as JobRow | undefined;
    return row ? this.rowToJob(row) : null;
  }

  getJobsByStatus(
    queueName: string,
    status: JobStatus,
    offset = 0,
    limit = 100
  ): Job[] {
    const rows = this.stmts.getJobsByStatus.all({
      queueName, status, offset, limit,
    }) as JobRow[];
    return rows.map((r) => this.rowToJob(r));
  }

  getJobCounts(queueName: string): Record<string, number> {
    const rows = this.stmts.countByStatus.all(queueName) as Array<{
      status: string;
      count: number;
    }>;
    const base: Record<string, number> = {
      waiting: 0, active: 0, completed: 0, failed: 0, delayed: 0,
    };
    for (const { status, count } of rows) {
      base[status] = count;
    }
    return base;
  }

  // ── Claim (atomic state transition) ────────────────────────────────────────

  claimJobs(
    queueName: string,
    limit: number,
    workerId: string,
    now: number
  ): Job[] {
    const rows = this.stmts.claimJobs.all({
      queueName, limit, workerId, now,
    }) as JobRow[];

    // Log started event for each claimed job
    for (const row of rows) {
      this.stmts.insertEvent.run({
        jobId: row.id,
        eventType: 'started',
        payload: JSON.stringify({ workerId }),
        now,
      });
    }

    return rows.map((r) => this.rowToJob(r));
  }

  // ── State updates ────────────────────────────────────────────────────────────

  markCompleted(id: string, result: string): void {
    const now = Date.now();
    this.stmts.markCompleted.run({ id, result, now });
    this.stmts.insertEvent.run({
      jobId: id, eventType: 'completed', payload: null, now,
    });

    // Auto-remove if flagged
    const row = this.stmts.getJobById.get(id) as JobRow | undefined;
    if (row?.remove_on_complete) {
      this.stmts.deleteJob.run(id);
    }
  }

  markFailed(id: string, error: string, stack: string): void {
    const now = Date.now();
    this.stmts.markFailed.run({ id, error, stack, now });
    this.stmts.insertEvent.run({
      jobId: id,
      eventType: 'failed',
      payload: JSON.stringify({ error }),
      now,
    });

    const row = this.stmts.getJobById.get(id) as JobRow | undefined;
    if (row?.remove_on_fail) {
      this.stmts.deleteJob.run(id);
    }
  }

  markForRetry(
    id: string,
    attempts: number,
    error: string,
    stack: string,
    delayedUntil: number
  ): void {
    const now = Date.now();
    this.stmts.markForRetry.run({ id, attempts, error, stack, delayedUntil, now });
    this.stmts.insertEvent.run({
      jobId: id,
      eventType: 'retrying',
      payload: JSON.stringify({ attempt: attempts, error, retryAt: delayedUntil }),
      now,
    });
  }

  markDiscarded(id: string): void {
    const now = Date.now();
    this.stmts.markDiscarded.run({ now, id });
    this.stmts.insertEvent.run({
      jobId: id, eventType: 'failed', payload: JSON.stringify({ discarded: true }), now,
    });
  }

  recordProgress(jobId: string, progress: number): void {
    this.stmts.updateProgress.run({
      jobId,
      payload: JSON.stringify({ progress }),
      now: Date.now(),
    });
  }

  recordLog(jobId: string, message: string): void {
    this.stmts.insertEvent.run({
      jobId,
      eventType: 'log',
      payload: JSON.stringify({ message }),
      now: Date.now(),
    });
  }

  // ── Stall recovery ────────────────────────────────────────────────────────────

  recoverStalledJobs(queueName: string, threshold: number): number {
    const result = this.stmts.recoverStalled.run({
      queueName, threshold, now: Date.now(),
    });
    return result.changes;
  }

  // ── Queue management ──────────────────────────────────────────────────────────

  ensureQueue(name: string): void {
    this.stmts.ensureQueue.run({ name, createdAt: Date.now() });
  }

  setQueuePaused(name: string, paused: boolean): void {
    this.stmts.setQueuePaused.run({ name, paused: paused ? 1 : 0 });
  }

  isQueuePaused(name: string): boolean {
    const row = this.stmts.isQueuePaused.get(name) as { paused: number } | undefined;
    return row?.paused === 1;
  }

  deleteJobsByStatus(
    queueName: string,
    status: JobStatus,
    before: number,
    limit: number
  ): number {
    const result = this.stmts.deleteJobsByStatus.run({
      queueName, status, before, limit,
    });
    return result.changes;
  }

  deleteQueue(name: string): void {
    const del = this.db.transaction(() => {
      this.db.prepare('DELETE FROM jobs WHERE queue_name = ?').run(name);
      this.stmts.deleteQueue.run(name);
    });
    del();
  }

  deleteJob(id: string): void {
    this.stmts.deleteJob.run(id);
  }

  getJobEvents(jobId: string): Array<{
    id: number; event_type: string; payload: string | null; timestamp: number;
  }> {
    return this.stmts.getEvents.all(jobId) as Array<{
      id: number; event_type: string; payload: string | null; timestamp: number;
    }>;
  }

  // ── Scheduled jobs ────────────────────────────────────────────────────────────

  insertScheduled(params: {
    id: string;
    queueName: string;
    jobName: string;
    cron: string;
    data: string;
    opts: string;
    nextRun: number;
    createdAt: number;
    updatedAt: number;
  }): void {
    this.stmts.insertScheduled.run(params);
  }

  getScheduledById(id: string): Record<string, unknown> | null {
    return (this.stmts.getScheduledById.get(id) as Record<string, unknown>) ?? null;
  }

  getDueScheduled(now: number, limit = 50): Array<Record<string, unknown>> {
    return this.stmts.getDueScheduled.all({ now, limit }) as Array<Record<string, unknown>>;
  }

  updateScheduledRun(id: string, lastRun: number, nextRun: number): void {
    this.stmts.updateScheduledRun.run({ id, lastRun, nextRun, now: Date.now() });
  }

  deleteScheduled(id: string): void {
    this.stmts.deleteScheduled.run(id);
  }

  setScheduledEnabled(id: string, enabled: boolean): void {
    this.stmts.setScheduledEnabled.run({ id, enabled: enabled ? 1 : 0, now: Date.now() });
  }

  listScheduled(queueName: string): Array<Record<string, unknown>> {
    return this.stmts.allScheduled.all(queueName) as Array<Record<string, unknown>>;
  }

  // ── Maintenance ───────────────────────────────────────────────────────────────

  /**
   * Prune expired jobs (TTL-based) and optionally vacuum.
   * Called automatically by Queue.add() when maxCompletedJobs is exceeded.
   */
  pruneExpired(): number {
    const result = this.db.prepare(`
      DELETE FROM jobs WHERE expires_at IS NOT NULL AND expires_at < ?
    `).run(Date.now());
    return result.changes;
  }

  pruneCompleted(queueName: string, keepCount: number): number {
    const result = this.db.prepare(`
      DELETE FROM jobs
      WHERE queue_name = ? AND status = 'completed'
        AND id NOT IN (
          SELECT id FROM jobs
          WHERE queue_name = ? AND status = 'completed'
          ORDER BY completed_at DESC
          LIMIT ?
        )
    `).run(queueName, queueName, keepCount);
    return result.changes;
  }

  pruneFailed(queueName: string, keepCount: number): number {
    const result = this.db.prepare(`
      DELETE FROM jobs
      WHERE queue_name = ? AND status = 'failed'
        AND id NOT IN (
          SELECT id FROM jobs
          WHERE queue_name = ? AND status = 'failed'
          ORDER BY failed_at DESC
          LIMIT ?
        )
    `).run(queueName, queueName, keepCount);
    return result.changes;
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────────

  close(): void {
    try {
      this.db.close();
      log.info('Database connection closed');
    } catch {
      // ignore double-close
    }
  }

  /** Raw database access for advanced users / tests. */
  get rawDb(): BetterDB {
    return this.db;
  }

  // ── Private helpers ───────────────────────────────────────────────────────────

  private rowToJob(row: JobRow): Job {
    return {
      id:            row.id,
      queueName:     row.queue_name,
      name:          row.name,
      data:          JSON.parse(row.data) as unknown,
      status:        row.status,
      priority:      row.priority,
      attempts:      row.attempts,
      maxAttempts:   row.max_attempts,
      retryStrategy: row.retry_strategy,
      retryDelay:    row.retry_delay,
      lastError:     row.last_error ?? undefined,
      errorStack:    row.error_stack ?? undefined,
      result:        row.result ? (JSON.parse(row.result) as unknown) : undefined,
      workerId:      row.worker_id ?? undefined,
      groupId:       row.group_id  ?? undefined,
      parentId:      row.parent_id ?? undefined,
      ttl:           row.ttl ?? undefined,
      createdAt:     new Date(row.created_at),
      updatedAt:     new Date(row.updated_at),
      delayedUntil:  row.delayed_until ? new Date(row.delayed_until) : undefined,
      startedAt:     row.started_at   ? new Date(row.started_at)    : undefined,
      completedAt:   row.completed_at ? new Date(row.completed_at)  : undefined,
      failedAt:      row.failed_at    ? new Date(row.failed_at)     : undefined,

      // These are patched in by the Worker before handing the job to the processor
      updateProgress: (_progress: number) => { /* patched by Worker */ },
      log:            (_message: string)   => { /* patched by Worker */ },
      discard:        ()                   => { /* patched by Worker */ },
    } as Job;
  }
}
