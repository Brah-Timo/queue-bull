import type { Hono } from 'hono';
import type { Queue } from '../core/Queue';
import type { JobStatus, Job } from '../types/Job';

// ─────────────────────────────────────────────────────────────────────────────
// Dashboard REST API routes — mounted under /api/
// ─────────────────────────────────────────────────────────────────────────────

export function registerRoutes(
  app: Hono,
  queues: Map<string, Queue>
): void {

  // ── GET /api/queues — list all queues with stats ───────────────────────────
  app.get('/api/queues', async (c) => {
    const result = await Promise.all(
      Array.from(queues.values()).map(async (q) => {
        const counts = await q.getJobCounts();
        const paused = await q.isPaused();
        return { name: q.name, counts, paused };
      })
    );
    return c.json(result);
  });

  // ── GET /api/queues/:name/jobs — paginated job list ───────────────────────
  app.get('/api/queues/:name/jobs', async (c) => {
    const queue = queues.get(c.req.param('name'));
    if (!queue) return c.json({ error: 'Queue not found' }, 404);

    const status = (c.req.query('status') ?? 'waiting') as JobStatus;
    const start  = parseInt(c.req.query('start') ?? '0', 10);
    const end    = parseInt(c.req.query('end')   ?? '50', 10);

    const jobs = await queue.getJobs(status, start, end);
    const counts = await queue.getJobCounts();

    return c.json({
      jobs: jobs.map(serializeJob),
      counts,
      pagination: { start, end, status },
    });
  });

  // ── GET /api/queues/:name/jobs/:jobId — single job detail ─────────────────
  app.get('/api/queues/:name/jobs/:jobId', async (c) => {
    const queue = queues.get(c.req.param('name'));
    if (!queue) return c.json({ error: 'Queue not found' }, 404);

    const job = await queue.getJob(c.req.param('jobId'));
    if (!job) return c.json({ error: 'Job not found' }, 404);

    // Include events audit trail
    const events = queue['_storage'].getJobEvents(job.id);

    return c.json({ ...serializeJob(job), events });
  });

  // ── POST /api/queues/:name/jobs/:jobId/retry — retry a failed job ─────────
  app.post('/api/queues/:name/jobs/:jobId/retry', async (c) => {
    const queue = queues.get(c.req.param('name'));
    if (!queue) return c.json({ error: 'Queue not found' }, 404);

    const job = await queue.retryJob(c.req.param('jobId'));
    if (!job) return c.json({ error: 'Job not found or not in failed state' }, 404);

    return c.json({ success: true, job: serializeJob(job) });
  });

  // ── DELETE /api/queues/:name/jobs/:jobId — remove a job ───────────────────
  app.delete('/api/queues/:name/jobs/:jobId', async (c) => {
    const queue = queues.get(c.req.param('name'));
    if (!queue) return c.json({ error: 'Queue not found' }, 404);

    await queue.removeJob(c.req.param('jobId'));
    return c.json({ success: true });
  });

  // ── POST /api/queues/:name/pause ───────────────────────────────────────────
  app.post('/api/queues/:name/pause', async (c) => {
    const queue = queues.get(c.req.param('name'));
    if (!queue) return c.json({ error: 'Queue not found' }, 404);
    await queue.pause();
    return c.json({ success: true, paused: true });
  });

  // ── POST /api/queues/:name/resume ──────────────────────────────────────────
  app.post('/api/queues/:name/resume', async (c) => {
    const queue = queues.get(c.req.param('name'));
    if (!queue) return c.json({ error: 'Queue not found' }, 404);
    await queue.resume();
    return c.json({ success: true, paused: false });
  });

  // ── POST /api/queues/:name/clean ───────────────────────────────────────────
  app.post('/api/queues/:name/clean', async (c) => {
    const queue = queues.get(c.req.param('name'));
    if (!queue) return c.json({ error: 'Queue not found' }, 404);

    const body = await c.req.json<{
      grace?: number;
      limit?: number;
      status?: 'completed' | 'failed';
    }>();

    const removed = await queue.clean(
      body.grace  ?? 0,
      body.limit  ?? 1_000,
      body.status ?? 'completed'
    );

    return c.json({ success: true, removed });
  });

  // ── GET /api/queues/:name/retry-all-failed ────────────────────────────────
  app.post('/api/queues/:name/retry-all-failed', async (c) => {
    const queue = queues.get(c.req.param('name'));
    if (!queue) return c.json({ error: 'Queue not found' }, 404);

    const failedJobs = await queue.getJobs('failed', 0, 1_000);
    const results = await Promise.allSettled(
      failedJobs.map((j) => queue.retryJob(j.id))
    );

    const succeeded = results.filter((r) => r.status === 'fulfilled').length;
    return c.json({ success: true, retried: succeeded });
  });

  // ── GET /api/health ────────────────────────────────────────────────────────
  app.get('/api/health', (c) => c.json({
    status: 'ok',
    queues: queues.size,
    uptime: process.uptime(),
    memory: process.memoryUsage(),
    version: process.env['npm_package_version'] ?? 'unknown',
  }));
}

// ── Serialisation helper ──────────────────────────────────────────────────────

function serializeJob(job: Job) {
  return {
    id:           job.id,
    queueName:    job.queueName,
    name:         job.name,
    data:         job.data,
    status:       job.status,
    priority:     job.priority,
    attempts:     job.attempts,
    maxAttempts:  job.maxAttempts,
    retryStrategy: job.retryStrategy,
    retryDelay:   job.retryDelay,
    lastError:    job.lastError,
    errorStack:   job.errorStack,
    result:       job.result,
    groupId:      job.groupId,
    parentId:     job.parentId,
    createdAt:    job.createdAt.toISOString(),
    updatedAt:    job.updatedAt.toISOString(),
    startedAt:    job.startedAt?.toISOString(),
    completedAt:  job.completedAt?.toISOString(),
    failedAt:     job.failedAt?.toISOString(),
    delayedUntil: job.delayedUntil?.toISOString(),
  };
}
