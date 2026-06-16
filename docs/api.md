# queue-bull API Reference

## Queue

### Constructor

```typescript
new Queue(name: string, options?: QueueOptions)
```

| Option | Type | Default | Description |
|---|---|---|---|
| `dbPath` | `string` | `'./queue-bull.db'` | Path to the SQLite database file |
| `maxCompletedJobs` | `number` | `1000` | Auto-prune completed jobs above this count |
| `maxFailedJobs` | `number` | `500` | Auto-prune failed jobs above this count |
| `verbose` | `boolean` | `false` | Enable debug logging |
| `defaultJobOptions` | `JobOptions` | see below | Per-queue defaults for all jobs |

### Methods

#### `add(name, data, opts?): Promise<Job>`
Enqueue a single job. Persisted atomically before resolving.

```typescript
const job = await queue.add('sendEmail', { to: 'user@example.com' }, {
  priority: 10,
  delay: 5000,      // ms before becoming eligible
  attempts: 5,
  retryDelay: 1000,
  ttl: 60_000,      // auto-expire if not processed within 60s
});
```

#### `addBulk(jobs): Promise<Job[]>`
Insert multiple jobs in a single SQLite transaction. Much faster than looping `add()`.

```typescript
await queue.addBulk([
  { name: 'send', data: { to: 'a@b.com' } },
  { name: 'send', data: { to: 'c@d.com' }, opts: { priority: 5 } },
]);
```

#### `getJob(id): Promise<Job | null>`
Fetch a job by its ID.

#### `getJobs(status, start?, end?): Promise<Job[]>`
Paginated list of jobs by status (`'waiting' | 'active' | 'completed' | 'failed' | 'delayed'`).

#### `getJobCounts(): Promise<Record<string, number>>`
Returns `{ waiting, active, completed, failed, delayed }` counts.

#### `pause() / resume() / isPaused()`
Control whether workers pick up new jobs from this queue.

#### `clean(grace, limit, status?): Promise<number>`
Delete old completed/failed jobs older than `grace` ms.

#### `retryJob(id): Promise<Job | null>`
Reset a failed job to `waiting` with zero attempts.

#### `obliterate(): Promise<void>`
Permanently delete the queue and all its jobs.

#### `close(): Promise<void>`
Close the SQLite connection. Call on application shutdown.

---

## Worker

### Constructor

```typescript
new Worker(queueName: string, processor: (job: Job) => Promise<unknown>, options?: WorkerOptions)
```

| Option | Type | Default | Description |
|---|---|---|---|
| `concurrency` | `number` | `1` | Max simultaneous jobs |
| `pollInterval` | `number` | `1000` | ms between queue checks |
| `lockDuration` | `number` | `30000` | ms before an active job is considered stalled |
| `stalledCheckInterval` | `number` | `15000` | ms between stall checks |
| `drainTimeout` | `number` | `30000` | ms to wait for jobs during graceful close |
| `dbPath` | `string` | `'./queue-bull.db'` | Must match the Queue's dbPath |

### Events

```typescript
worker.on('job:active',    (job) => { ... });
worker.on('job:completed', (job, result) => { ... });
worker.on('job:failed',    (job, error) => { ... });
worker.on('job:retrying',  (job, error, delay) => { ... });
worker.on('job:progress',  (job, percent) => { ... });
worker.on('stalled:recovered', (count) => { ... });
```

### `job.updateProgress(value: number): void`
Report progress (0–100) from within the processor function.

### `close(drain?: boolean): Promise<void>`
Shut down the worker. Pass `true` to drain in-flight jobs gracefully.

---

## JobOptions

| Field | Type | Default | Description |
|---|---|---|---|
| `priority` | `number` | `0` | Higher = processed first |
| `delay` | `number` | `0` | ms before the job becomes eligible |
| `attempts` | `number` | `3` | Total attempts (including first) |
| `retryStrategy` | `'exponential' \| 'linear' \| 'smart'` | `'exponential'` | |
| `retryDelay` | `number` | `1000` | Base delay in ms |
| `ttl` | `number \| null` | `null` | Expire job after N ms if unprocessed |
| `jobId` | `string` | auto | Idempotency key |
| `groupId` | `string \| null` | `null` | Group related jobs |
| `removeOnComplete` | `boolean` | `false` | Auto-delete after success |
| `removeOnFail` | `boolean` | `false` | Auto-delete after final failure |
