import { EventEmitter } from 'events';
import type { SQLiteAdapter } from '../storage/SQLiteAdapter';
import type { Job } from '../types/Job';
import type { WorkerEventMap } from '../types/index';

// ─────────────────────────────────────────────────────────────────────────────
// QueueEvents — cross-process observable event bus
//
// Unlike Worker events (which only fire in the process that runs the worker),
// QueueEvents polls the job_events table in SQLite, so multiple processes or
// services can subscribe to queue activity without direct IPC.
// ─────────────────────────────────────────────────────────────────────────────

export type QueueEventName = keyof WorkerEventMap;

export class QueueEvents extends EventEmitter {
  private queueName: string;
  private polling: NodeJS.Timeout | null = null;
  private lastEventId = 0;
  private pollIntervalMs: number;

  // We keep a lazy reference to the adapter to avoid circular deps
  private getAdapter: () => SQLiteAdapter;

  constructor(
    queueName: string,
    options: {
      dbPath?: string;
      pollInterval?: number;
    } = {}
  ) {
    super();
    this.queueName = queueName;
    this.pollIntervalMs = options.pollInterval ?? 1000;

    const { SQLiteAdapter } = require('../storage/SQLiteAdapter') as typeof import('../storage/SQLiteAdapter');
    const adapter = new SQLiteAdapter(options.dbPath ?? './queue-bull.db');
    this.getAdapter = () => adapter;

    // Seed lastEventId so we don't replay historical events on startup
    const row = adapter.rawDb.prepare(
      'SELECT MAX(id) AS max_id FROM job_events'
    ).get() as { max_id: number | null } | undefined;
    this.lastEventId = row?.max_id ?? 0;

    this.startPolling();
  }

  private startPolling(): void {
    this.polling = setInterval(() => this.poll(), this.pollIntervalMs);
    // Allow the process to exit even if this timer is still running
    this.polling.unref();
  }

  private poll(): void {
    const adapter = this.getAdapter();
    const rows = adapter.rawDb.prepare(`
      SELECT e.id, e.job_id, e.event_type, e.payload, e.timestamp,
             j.queue_name
      FROM   job_events e
      JOIN   jobs j ON j.id = e.job_id
      WHERE  j.queue_name = ?
        AND  e.id > ?
      ORDER BY e.id ASC
      LIMIT 200
    `).all(this.queueName, this.lastEventId) as Array<{
      id: number;
      job_id: string;
      event_type: string;
      payload: string | null;
      timestamp: number;
      queue_name: string;
    }>;

    for (const row of rows) {
      this.lastEventId = row.id;
      const payload = row.payload ? (JSON.parse(row.payload) as Record<string, unknown>) : {};

      // Map SQLite event_type → typed emit
      switch (row.event_type) {
        case 'enqueued':
          this.emit('waiting', row.job_id, payload);
          break;
        case 'started':
          this.emit('active', row.job_id, payload);
          break;
        case 'completed':
          this.emit('completed', row.job_id, payload);
          break;
        case 'failed':
          this.emit('failed', row.job_id, payload);
          break;
        case 'retrying':
          this.emit('retrying', row.job_id, payload);
          break;
        case 'progress':
          this.emit('progress', row.job_id, (payload as { progress: number }).progress);
          break;
        case 'log':
          this.emit('log', row.job_id, (payload as { message: string }).message);
          break;
        case 'stalled':
          this.emit('stalled', row.job_id, payload);
          break;
        default:
          this.emit(row.event_type, row.job_id, payload);
      }
    }
  }

  // ── Typed event helpers ─────────────────────────────────────────────────────

  onWaiting(handler: (jobId: string) => void): this {
    return this.on('waiting', handler);
  }

  onActive(handler: (jobId: string, meta: Record<string, unknown>) => void): this {
    return this.on('active', handler);
  }

  onCompleted(handler: (jobId: string, result: unknown) => void): this {
    return this.on('completed', handler);
  }

  onFailed(handler: (jobId: string, error: Record<string, unknown>) => void): this {
    return this.on('failed', handler);
  }

  onProgress(handler: (jobId: string, progress: number) => void): this {
    return this.on('progress', handler);
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────────

  async close(): Promise<void> {
    if (this.polling) {
      clearInterval(this.polling);
      this.polling = null;
    }
    this.getAdapter().close();
    this.removeAllListeners();
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Typed strongly-typed event emitter helper (for internal use)
// ─────────────────────────────────────────────────────────────────────────────

export class TypedEmitter<Events extends Record<string, unknown[]>> extends EventEmitter {
  typedOn<K extends keyof Events & string>(
    event: K,
    listener: (...args: Events[K]) => void
  ): this {
    return this.on(event, listener as (...args: unknown[]) => void);
  }

  typedOnce<K extends keyof Events & string>(
    event: K,
    listener: (...args: Events[K]) => void
  ): this {
    return this.once(event, listener as (...args: unknown[]) => void);
  }

  typedEmit<K extends keyof Events & string>(
    event: K,
    ...args: Events[K]
  ): boolean {
    return this.emit(event, ...(args as unknown[]));
  }

  typedOff<K extends keyof Events & string>(
    event: K,
    listener: (...args: Events[K]) => void
  ): this {
    return this.off(event, listener as (...args: unknown[]) => void);
  }
}

// Convenience type alias for the Job-typed emitter used by Worker
export type JobEmitter = TypedEmitter<{
  'job:active':    [job: Job];
  'job:completed': [job: Job, result: unknown];
  'job:failed':    [job: Job, error: Error];
  'job:retrying':  [job: Job, error: Error, delay: number];
  'job:progress':  [job: Job, progress: number];
  'job:log':       [job: Job, message: string];
  'stalled:recovered': [count: number];
  'worker:closed': [];
  'worker:error':  [error: Error];
}>;
