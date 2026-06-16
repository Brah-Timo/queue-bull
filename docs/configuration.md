# queue-bull — Configuration Reference

This page documents every configuration option accepted by `Queue`, `Worker`, and `Scheduler`.

---

## Queue Options

```typescript
import { Queue } from 'queue-bull';

const queue = new Queue('my-queue', {
  dbPath: './data/jobs.db',
  maxCompletedJobs: 2000,
  maxFailedJobs: 500,
  defaultJobOptions: {
    attempts: 3,
    retryStrategy: 'exponential',
    retryDelay: 1000,
  },
  verbose: false,
});
```

| Option | Type | Default | Description |
|---|---|---|---|
| `dbPath` | `string` | `'./queue-bull.db'` | Path to the SQLite file. All queues sharing a file must use the same path. |
| `maxCompletedJobs` | `number` | `1000` | Auto-prune completed jobs when this count is exceeded. `0` = unlimited. |
| `maxFailedJobs` | `number` | `500` | Auto-prune failed jobs when this count is exceeded. `0` = unlimited. |
| `verbose` | `boolean` | `false` | Emit debug-level log lines (schema creation, every job enqueue). |
| `defaultJobOptions` | `Partial<JobOptions>` | see below | Defaults applied to every `add()` call on this queue. |

### Default `JobOptions`

| Field | Default | Description |
|---|---|---|
| `priority` | `0` | Higher number = processed first. |
| `delay` | `0` | Milliseconds before the job becomes eligible. |
| `attempts` | `3` | Total attempts (first run + retries). |
| `retryStrategy` | `'exponential'` | `'exponential'` \| `'linear'` \| `'smart'`. |
| `retryDelay` | `1000` | Base delay in ms between retries. |
| `ttl` | `null` | Job expires after N ms if still waiting. `null` = never. |
| `removeOnComplete` | `false` | Delete the job record after successful completion. |
| `removeOnFail` | `false` | Delete the job record after the final failure attempt. |

---

## Worker Options

```typescript
import { Worker } from 'queue-bull';

const worker = new Worker('my-queue', processor, {
  concurrency: 5,
  pollInterval: 500,
  lockDuration: 45_000,
  stalledCheckInterval: 10_000,
  drainTimeout: 60_000,
  dbPath: './data/jobs.db',
});
```

| Option | Type | Default | Description |
|---|---|---|---|
| `concurrency` | `number` | `1` | Maximum number of jobs processed simultaneously. |
| `pollInterval` | `number` | `1000` | Milliseconds between polls when the queue is empty. |
| `lockDuration` | `number` | `30000` | Milliseconds an active job holds its lock. A job exceeding this is considered stalled. Must be longer than your slowest job. |
| `stalledCheckInterval` | `number` | `15000` | How often to scan for stalled jobs (ms). Should be ≤ `lockDuration / 2`. |
| `drainTimeout` | `number` | `30000` | Maximum ms to wait for in-flight jobs during `close(true)`. |
| `dbPath` | `string` | `'./queue-bull.db'` | Must match the `Queue`'s `dbPath`. |

### Choosing `lockDuration`

```
lockDuration > max job execution time + some buffer (2–5×)
```

If jobs regularly take ~10 s, use `lockDuration: 60_000`. Too low means healthy jobs get falsely marked stalled.

---

## Scheduler Options

```typescript
import { Scheduler } from 'queue-bull';

const scheduler = new Scheduler(queue, {
  tickInterval: 10_000,
  missedRunWindow: 5 * 60_000,
});
```

| Option | Type | Default | Description |
|---|---|---|---|
| `tickInterval` | `number` | `10000` | How often (ms) the scheduler checks for due cron jobs. |
| `missedRunWindow` | `number` | `300000` | Missed runs within this window (ms before startup) are re-enqueued. |

---

## Job Options (per-job overrides)

Individual `add()` calls can override any `defaultJobOptions`:

```typescript
await queue.add('sendEmail', payload, {
  priority: 10,          // override default priority
  delay: 30_000,         // defer 30 seconds
  attempts: 5,           // override default attempts
  retryStrategy: 'smart',
  retryDelay: 2000,
  ttl: 5 * 60_000,       // expire if not picked up in 5 min
  jobId: 'idempotency-key-abc123',  // deduplicate
  groupId: 'user-42',    // group related jobs
  parentId: 'parent-job-id',        // soft dependency reference
  removeOnComplete: true,
  removeOnFail: false,
});
```

| Field | Type | Description |
|---|---|---|
| `priority` | `number` | Higher = first. Negative values are valid. |
| `delay` | `number` | ms before job enters the `waiting` pool. |
| `attempts` | `number` | Total attempts including the first run. |
| `retryStrategy` | `'exponential' \| 'linear' \| 'smart'` | Backoff algorithm. |
| `retryDelay` | `number` | Base delay (ms). Doubles each retry for `exponential`. |
| `ttl` | `number \| null` | Auto-expire if not started within this window. |
| `jobId` | `string` | Idempotency key — duplicate IDs are silently ignored. |
| `groupId` | `string \| null` | Logical group for related jobs (used for `getJobsByGroup`). |
| `parentId` | `string \| null` | Soft reference to a parent job. |
| `removeOnComplete` | `boolean` | Auto-delete after success. |
| `removeOnFail` | `boolean` | Auto-delete after all retries exhausted. |
| `data` | `unknown` | Arbitrary JSON-serializable payload. |

---

## Retry Strategies

### `exponential` (default)

```
delay[n] = retryDelay * 2^(n-1)

attempt 1 fails → retry after 1 000 ms
attempt 2 fails → retry after 2 000 ms
attempt 3 fails → retry after 4 000 ms
```

### `linear`

```
delay[n] = retryDelay   (constant)

attempt 1 fails → retry after 2 000 ms
attempt 2 fails → retry after 2 000 ms
```

### `smart`

Inspects the error to decide whether to retry at all:

| Error type | Action |
|---|---|
| HTTP 4xx (except 429) | Discard immediately (permanent failure) |
| HTTP 429 / 503 | Retry with exponential backoff |
| Network timeout / ECONNRESET | Retry |
| Custom `DiscardError` | Discard immediately |
| Everything else | Retry with exponential backoff |

```typescript
import { Worker, DiscardError } from 'queue-bull';

const worker = new Worker('payments', async (job) => {
  if (job.data.amount <= 0) {
    throw new DiscardError('Invalid amount — will not retry');
  }
  // ...
});
```

---

## Environment Variables

queue-bull reads no environment variables by default. All configuration is passed programmatically. For secrets management, use your own env loader:

```typescript
import { Queue } from 'queue-bull';

const queue = new Queue('jobs', {
  dbPath: process.env.QUEUE_DB_PATH ?? './jobs.db',
  verbose: process.env.NODE_ENV === 'development',
});
```

---

## SQLite Tuning

queue-bull applies sensible WAL-mode PRAGMAs on startup:

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous  = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA cache_size   = -64000;   -- 64 MB page cache
PRAGMA foreign_keys = ON;
```

For workloads exceeding ~50 k jobs/min, consider a dedicated SQLite file per queue and increasing `cache_size`.
