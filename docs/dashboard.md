# Dashboard UI

queue-bull ships a lightweight monitoring dashboard built with [Hono](https://hono.dev). It provides real-time job inspection, retry controls, and queue management through a browser UI.

## Installation

The dashboard requires two optional peer dependencies:

```bash
npm install hono @hono/node-server
```

## Usage

```typescript
import { Queue } from 'queue-bull';
import { createDashboard } from 'queue-bull/ui';

const emailQueue   = new Queue('email',   { dbPath: './app.db' });
const reportQueue  = new Queue('reports', { dbPath: './app.db' });

const dashboard = createDashboard({
  queues: [emailQueue, reportQueue],
  port: 4000,
  auth: { username: 'admin', password: 'secret' }, // optional
  refreshInterval: 3000, // frontend auto-poll ms
});

await dashboard.start();
// → http://localhost:4000
```

## Options

| Option | Type | Default | Description |
|---|---|---|---|
| `queues` | `Queue[]` | required | Queues to monitor |
| `port` | `number` | `4000` | TCP port |
| `hostname` | `string` | `'0.0.0.0'` | Bind address |
| `auth` | `{ username, password }` | none | HTTP Basic Auth |
| `refreshInterval` | `number` | `5000` | Frontend poll interval in ms |
| `basePath` | `string` | `''` | URL prefix (e.g. `'/bull'`) |

## REST API

The dashboard exposes a REST API under `/api/`:

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/queues` | List all queues with counts |
| `GET` | `/api/queues/:name/jobs` | Paginated job list (`?status=&start=&end=`) |
| `GET` | `/api/queues/:name/jobs/:id` | Single job detail + events |
| `POST` | `/api/queues/:name/jobs/:id/retry` | Retry a failed job |
| `DELETE` | `/api/queues/:name/jobs/:id` | Remove a job |
| `POST` | `/api/queues/:name/pause` | Pause the queue |
| `POST` | `/api/queues/:name/resume` | Resume the queue |
| `POST` | `/api/queues/:name/clean` | Clean old jobs (`grace`, `limit`, `status`) |
| `POST` | `/api/queues/:name/retry-all-failed` | Retry all failed jobs |
| `GET` | `/api/health` | Health check + uptime |

## Embedding in an Existing Server

```typescript
const { app } = createDashboard({ queues: [myQueue] });

// Mount the Hono app into your existing Express server
expressApp.use('/bull', (req, res) => app.fetch(req as any, res as any));
```
