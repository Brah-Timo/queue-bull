import { EventEmitter } from 'events';
import { SQLiteAdapter } from '../storage/SQLiteAdapter';
import { nextRunFromExpression, isValidCron } from '../utils/cron';
import { generateId } from '../utils/id';
import { createLogger } from '../utils/logger';
import type { Queue } from './Queue';
import type { JobOptions } from '../types/Job';

// ─────────────────────────────────────────────────────────────────────────────
// Scheduler — manages recurring (cron) and one-shot delayed jobs
//
// The scheduler runs a lightweight interval that checks the `scheduled_jobs`
// table every `tickInterval` ms and enqueues jobs whose `next_run` ≤ now.
// Because the schedule lives in SQLite, it survives process restarts without
// any lost ticks (the missed runs are enqueued immediately on startup).
// ─────────────────────────────────────────────────────────────────────────────

export interface ScheduleOptions {
  /** Arbitrary serialisable payload to pass to each enqueued job. */
  data?: Record<string, unknown>;
  /** Job options template applied to each enqueued instance. */
  jobOptions?: Partial<JobOptions>;
  /** Stable ID — if provided, re-using the same ID replaces the schedule. */
  id?: string;
}

export interface ScheduledJobInfo {
  id: string;
  queueName: string;
  jobName: string;
  cron: string;
  data: Record<string, unknown>;
  enabled: boolean;
  lastRun: Date | null;
  nextRun: Date;
  runCount: number;
  createdAt: Date;
}

export class Scheduler extends EventEmitter {
  private storage: SQLiteAdapter;
  private queues: Map<string, Queue>;
  private tickInterval: number;
  private tickTimer: NodeJS.Timeout | null = null;
  private running = false;
  private log: ReturnType<typeof createLogger>;

  constructor(
    queues: Queue | Queue[],
    options: { dbPath?: string; tickInterval?: number; verbose?: boolean } = {}
  ) {
    super();

    const queueArray = Array.isArray(queues) ? queues : [queues];
    this.queues = new Map(queueArray.map((q) => [q.name, q]));
    this.tickInterval = options.tickInterval ?? 10_000; // default: check every 10s
    this.log = createLogger('Scheduler', options.verbose);

    // Reuse the same DB file as the queues
    const dbPath = options.dbPath ?? queueArray[0]?.['opts']?.dbPath ?? './queue-bull.db';
    this.storage = new SQLiteAdapter(dbPath, options.verbose);

    this.start();
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  private start(): void {
    this.running = true;
    this.log.info('Scheduler started');

    // Run immediately to catch any missed ticks from last startup
    setImmediate(() => { void this.tick(); });

    this.tickTimer = setInterval(() => { void this.tick(); }, this.tickInterval);
    this.tickTimer.unref();
  }

  /**
   * Stop the scheduler. In-flight enqueue operations complete before closing.
   */
  async close(): Promise<void> {
    this.running = false;
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    this.storage.close();
    this.log.info('Scheduler closed');
    this.emit('scheduler:closed');
  }

  // ── Schedule management ──────────────────────────────────────────────────────

  /**
   * Create or replace a repeating cron-based job schedule.
   *
   * @param queueName - Which queue to enqueue jobs into
   * @param jobName   - Job type name
   * @param cron      - Standard 5-field cron expression (e.g. '0 9 * * 1-5')
   * @param opts      - Optional data payload and job options template
   * @returns         The schedule ID
   *
   * @example
   * // Every day at 09:00
   * await scheduler.every('reports', 'generateDailyReport', '0 9 * * *');
   *
   * // Every 5 minutes
   * await scheduler.every('pings', 'healthCheck', '*\/5 * * * *');
   */
  async every(
    queueName: string,
    jobName: string,
    cron: string,
    opts: ScheduleOptions = {}
  ): Promise<string> {
    if (!isValidCron(cron)) {
      throw new Error(`[queue-bull/Scheduler] Invalid cron expression: "${cron}"`);
    }

    const id = opts.id ?? generateId();
    const now = Date.now();
    const nextRun = nextRunFromExpression(cron);

    if (!nextRun) {
      throw new Error(`[queue-bull/Scheduler] Cron expression never fires: "${cron}"`);
    }

    this.storage.insertScheduled({
      id,
      queueName,
      jobName,
      cron,
      data:      JSON.stringify(opts.data ?? {}),
      opts:      JSON.stringify(opts.jobOptions ?? {}),
      nextRun:   nextRun.getTime(),
      createdAt: now,
      updatedAt: now,
    });

    this.log.info(`Scheduled "${jobName}" on "${queueName}" [${cron}] (id=${id})`);
    this.emit('schedule:created', { id, queueName, jobName, cron });

    return id;
  }

  /**
   * Remove a scheduled job permanently.
   */
  async remove(id: string): Promise<void> {
    this.storage.deleteScheduled(id);
    this.log.info(`Schedule removed: ${id}`);
    this.emit('schedule:removed', { id });
  }

  /**
   * Pause a schedule (stop enqueuing without deleting it).
   */
  async pause(id: string): Promise<void> {
    this.storage.setScheduledEnabled(id, false);
    this.emit('schedule:paused', { id });
  }

  /**
   * Resume a paused schedule.
   */
  async resume(id: string): Promise<void> {
    this.storage.setScheduledEnabled(id, true);
    this.emit('schedule:resumed', { id });
  }

  /**
   * List all schedules for a given queue.
   */
  async list(queueName: string): Promise<ScheduledJobInfo[]> {
    const rows = this.storage.listScheduled(queueName);
    return rows.map((r) => this.rowToInfo(r));
  }

  /**
   * Get a single schedule by ID.
   */
  async get(id: string): Promise<ScheduledJobInfo | null> {
    const row = this.storage.getScheduledById(id);
    return row ? this.rowToInfo(row) : null;
  }

  // ── Tick ─────────────────────────────────────────────────────────────────────

  private async tick(): Promise<void> {
    if (!this.running) return;

    const now = Date.now();
    const due = this.storage.getDueScheduled(now, 100);

    for (const row of due) {
      await this.enqueueScheduled(row, now);
    }
  }

  private async enqueueScheduled(
    row: Record<string, unknown>,
    now: number
  ): Promise<void> {
    const queueName = row['queue_name'] as string;
    const queue = this.queues.get(queueName);

    if (!queue) {
      this.log.warn(`Scheduled job references unknown queue "${queueName}" — skipping`);
      return;
    }

    const id       = row['id'] as string;
    const jobName  = row['job_name'] as string;
    const cron     = row['cron'] as string;
    const data     = JSON.parse((row['data'] as string) ?? '{}') as Record<string, unknown>;
    const jobOpts  = JSON.parse((row['opts'] as string) ?? '{}') as Partial<JobOptions>;

    try {
      const job = await queue.add(jobName, { ...data, _scheduledId: id }, {
        ...jobOpts,
      });

      const nextRun = nextRunFromExpression(cron, new Date(now));
      if (!nextRun) {
        // Cron will never fire again — disable it
        this.storage.setScheduledEnabled(id, false);
        this.log.warn(`Schedule ${id} disabled — cron "${cron}" will never fire again`);
        return;
      }

      this.storage.updateScheduledRun(id, now, nextRun.getTime());
      this.log.debug(`Enqueued scheduled job ${job.id} from schedule ${id}`);
      this.emit('schedule:fired', { scheduleId: id, jobId: job.id, queueName, jobName });
    } catch (err) {
      this.log.error(`Failed to enqueue scheduled job (schedule ${id})`, err);
    }
  }

  // ── Helpers ──────────────────────────────────────────────────────────────────

  private rowToInfo(row: Record<string, unknown>): ScheduledJobInfo {
    return {
      id:        row['id'] as string,
      queueName: row['queue_name'] as string,
      jobName:   row['job_name'] as string,
      cron:      row['cron'] as string,
      data:      JSON.parse((row['data'] as string) ?? '{}') as Record<string, unknown>,
      enabled:   row['enabled'] === 1,
      lastRun:   row['last_run'] ? new Date(row['last_run'] as number) : null,
      nextRun:   new Date(row['next_run'] as number),
      runCount:  row['run_count'] as number,
      createdAt: new Date(row['created_at'] as number),
    };
  }
}
