// ─────────────────────────────────────────────────────────────────────────────
// queue-bull — public API surface
//
// Everything users need is re-exported from here. Internal modules should
// never be imported directly by application code.
// ─────────────────────────────────────────────────────────────────────────────

// ── Core classes ───────────────────────────────────────────────────────────────
export { Queue }         from './core/Queue';
export { Worker }        from './core/Worker';
export { QueueEvents }   from './core/QueueEvents';
export { Scheduler }     from './core/Scheduler';

// ── Error types ────────────────────────────────────────────────────────────────
export { DiscardError }  from './core/Worker';

// ── Types ──────────────────────────────────────────────────────────────────────
export type {
  // Job
  JobStatus,
  RetryStrategy,
  JobOptions,
  Job,
  JobRow,
} from './types/Job';

export type {
  QueueOptions,
  ResolvedQueueOptions,
} from './types/QueueOptions';

export type {
  WorkerOptions,
  ResolvedWorkerOptions,
} from './types/WorkerOptions';

export type {
  QueueEventMap,
  WorkerEventMap,
} from './types/index';

// ── Scheduler types ────────────────────────────────────────────────────────────
export type {
  ScheduleOptions,
  ScheduledJobInfo,
} from './core/Scheduler';

// ── Retry utilities (advanced usage) ──────────────────────────────────────────
export { getRetryDelay }         from './retry/RetryStrategy';
export { exponentialDelay }      from './retry/ExponentialBackoff';
export { linearDelay }           from './retry/LinearBackoff';
export { smartRetryDecision }    from './retry/SmartRetry';

// ── Cron utilities ─────────────────────────────────────────────────────────────
export {
  parseCron,
  nextRun,
  nextRunFromExpression,
  isValidCron,
  CronParseError,
} from './utils/cron';

// ── Logging ────────────────────────────────────────────────────────────────────
export { setLogHandler, createLogger } from './utils/logger';
export type { LogLevel, LogEntry, LogHandler } from './utils/logger';

// ── Version ────────────────────────────────────────────────────────────────────
// eslint-disable-next-line @typescript-eslint/no-var-requires
export const VERSION: string =
  // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
  (require('../package.json') as { version: string }).version;
