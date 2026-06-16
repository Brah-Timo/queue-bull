// ─────────────────────────────────────────────────────────────────────────────
// Public type re-exports
// ─────────────────────────────────────────────────────────────────────────────

export type {
  JobStatus,
  RetryStrategy,
  JobOptions,
  Job,
  JobRow,
} from './Job';

export type {
  QueueOptions,
  ResolvedQueueOptions,
} from './QueueOptions';

export type {
  WorkerOptions,
  ResolvedWorkerOptions,
} from './WorkerOptions';

import type { Job } from './Job';

// ─── Event maps ───────────────────────────────────────────────────────────────

export interface QueueEventMap {
  'job:added': [job: Job];
  'jobs:added': [jobs: Job[]];
  'queue:paused': [];
  'queue:resumed': [];
  'queue:obliterated': [];
  'queue:closed': [];
}

export interface WorkerEventMap {
  'job:active': [job: Job];
  'job:completed': [job: Job, result: unknown];
  'job:failed': [job: Job, error: Error];
  'job:retrying': [job: Job, error: Error, delay: number];
  'job:progress': [job: Job, progress: number];
  'job:log': [job: Job, message: string];
  'stalled:recovered': [count: number];
  'worker:closed': [];
  'worker:error': [error: Error];
}
