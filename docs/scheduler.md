# Scheduler — Cron & Recurring Jobs

The `Scheduler` class manages recurring (cron-based) jobs entirely inside SQLite. No external cron daemon required. Missed runs are re-enqueued on startup.

## Basic Usage

```typescript
import { Queue, Scheduler } from 'queue-bull';

const reportsQueue = new Queue('reports', { dbPath: './app.db' });

const scheduler = new Scheduler(reportsQueue, {
  tickInterval: 10_000, // check every 10 seconds (default)
});

// Run a job every day at 09:00 UTC
const schedId = await scheduler.every('reports', 'dailySummary', '0 9 * * *', {
  data: { format: 'pdf' },
});

// Every 5 minutes
await scheduler.every('pings', 'healthCheck', '*/5 * * * *');

// Weekdays at 08:30
await scheduler.every('reports', 'weeklyKpi', '30 8 * * 1-5');

// Pause/resume without deleting
await scheduler.pause(schedId);
await scheduler.resume(schedId);

// Remove permanently
await scheduler.remove(schedId);

// Shutdown
await scheduler.close();
```

## Cron Expression Format

Standard 5-field cron: `minute hour day-of-month month day-of-week`

| Field | Range | Wildcards |
|---|---|---|
| Minute | 0–59 | `*`, `*/N`, `a-b` |
| Hour | 0–23 | `*`, `*/N`, `a-b` |
| Day of month | 1–31 | `*`, `*/N`, `a-b` |
| Month | 1–12 | `*`, names (`jan`–`dec`) |
| Day of week | 0–6 (0=Sun) | `*`, names (`sun`–`sat`) |

### Examples

| Expression | Meaning |
|---|---|
| `* * * * *` | Every minute |
| `0 * * * *` | Every hour on the hour |
| `0 9 * * 1-5` | Weekdays at 09:00 |
| `0 0 1 * *` | First day of every month |
| `*/15 * * * *` | Every 15 minutes |
| `0 9,17 * * *` | At 09:00 and 17:00 daily |

> All times are interpreted as **UTC**.

## Cron Utilities

```typescript
import { parseCron, nextRun, isValidCron } from 'queue-bull';

isValidCron('0 9 * * 1-5'); // true
isValidCron('60 * * * *');  // false (minute out of range)

const parsed = parseCron('0 9 * * 1');
const next   = nextRun(parsed); // next Monday at 09:00 UTC
```

## Scheduler Events

```typescript
scheduler.on('schedule:created', ({ id, queueName, jobName, cron }) => { ... });
scheduler.on('schedule:fired',   ({ scheduleId, jobId, queueName, jobName }) => { ... });
scheduler.on('schedule:removed', ({ id }) => { ... });
scheduler.on('schedule:paused',  ({ id }) => { ... });
scheduler.on('schedule:resumed', ({ id }) => { ... });
```
