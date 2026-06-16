# Getting Started with queue-bull

queue-bull is a persistent, Redis-free job queue backed by SQLite. It guarantees zero job loss, supports retries with exponential/linear backoff, cron scheduling, and a built-in monitoring dashboard.

## Installation

```bash
npm install queue-bull
```

> **Note:** `better-sqlite3` is a native addon. If you see an `ERR_DLOPEN_FAILED` error after upgrading Node.js, run:
> ```bash
> npm rebuild better-sqlite3
> ```

## Quick Start

```typescript
import { Queue, Worker } from 'queue-bull';

// 1. Create a queue
const queue = new Queue('email', {
  dbPath: './myapp.db',
  defaultJobOptions: { attempts: 3, retryDelay: 2000 },
});

// 2. Add a job
await queue.add('sendWelcome', { to: 'user@example.com', name: 'Alice' });

// 3. Process jobs
const worker = new Worker('email', async (job) => {
  console.log('Sending email to', job.data.to);
  await sendEmail(job.data);
}, { concurrency: 5 });

// 4. Shutdown gracefully
process.on('SIGTERM', async () => {
  await worker.close(true); // drain in-flight jobs
  await queue.close();
});
```

## Core Concepts

### Queue
A `Queue` is a named channel that accepts jobs. Multiple queues can share the same SQLite file. All `add()` / `addBulk()` calls are synchronous SQLite writes — a process crash immediately after `add()` will **not** lose the job.

### Worker
A `Worker` subscribes to a queue and processes jobs one-by-one (or concurrently up to `concurrency`). Workers automatically retry failed jobs, recover stalled jobs after `lockDuration`, and emit lifecycle events.

### Job Lifecycle
```
waiting → active → completed
                 ↘ failed (max attempts reached)
                 ↘ delayed (retry backoff pending)
```

### Retry Strategies
- **`exponential`** — delay doubles on each retry: 1s, 2s, 4s, 8s …
- **`linear`** — delay is fixed per retry: 2s, 2s, 2s …
- **`smart`** — uses HTTP status codes and error types to decide retry vs discard

## Next Steps

- [API Reference](./api.md)
- [Scheduler / Cron](./scheduler.md)
- [Dashboard UI](./dashboard.md)
- [Configuration Options](./configuration.md)
