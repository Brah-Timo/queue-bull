/**
 * queue-bull — Express.js Integration Example
 *
 * Demonstrates:
 *  - Adding jobs via HTTP endpoint
 *  - Polling job status via HTTP
 *  - Worker running in the same process
 *  - Graceful shutdown on SIGTERM
 *
 * Run with:
 *   npx ts-node --transpile-only examples/express-integration/index.ts
 */

import * as http from 'http';
import { Queue, Worker } from '../../src/index';

// ── Queue & Worker setup ──────────────────────────────────────────────────────

const reportQueue = new Queue('reports', {
  dbPath: '/tmp/reports.db',
  defaultJobOptions: { attempts: 3, retryStrategy: 'exponential' },
});

const worker = new Worker<{ userId: string; type: string }>(
  'reports',
  async (job) => {
    job.log(`Generating report for user ${job.data.userId}`);
    job.updateProgress(10);

    // Simulate expensive work
    await new Promise<void>((r) => setTimeout(r, 500));
    job.updateProgress(100);

    return {
      url: `https://reports.example.com/${job.data.userId}/${Date.now()}.pdf`,
      generatedAt: new Date().toISOString(),
    };
  },
  { dbPath: '/tmp/reports.db', concurrency: 5 }
);

// ── Minimal HTTP server (no framework dependency) ─────────────────────────────

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host}`);

  // POST /api/reports — enqueue a report generation job
  if (req.method === 'POST' && url.pathname === '/api/reports') {
    let body = '';
    for await (const chunk of req) body += chunk;

    const { userId, type } = JSON.parse(body) as { userId: string; type: string };
    const job = await reportQueue.add('generateReport', { userId, type });

    res.writeHead(202, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jobId: job.id, status: job.status }));
    return;
  }

  // GET /api/jobs/:id — check job status
  const match = url.pathname.match(/^\/api\/jobs\/([^/]+)$/);
  if (req.method === 'GET' && match) {
    const job = await reportQueue.getJob(match[1]);
    if (!job) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Job not found' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      id: job.id,
      status: job.status,
      attempts: job.attempts,
      result: job.result,
      createdAt: job.createdAt,
      completedAt: job.completedAt,
      lastError: job.lastError,
    }));
    return;
  }

  // GET /api/stats — queue stats
  if (req.method === 'GET' && url.pathname === '/api/stats') {
    const counts = await reportQueue.getJobCounts();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(counts));
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(3001, () => {
  console.log('🚀 Express example server running on http://localhost:3001');
  console.log('   POST /api/reports        — enqueue a report');
  console.log('   GET  /api/jobs/:id       — check job status');
  console.log('   GET  /api/stats          — queue statistics');
});

// ── Graceful shutdown ──────────────────────────────────────────────────────────

async function shutdown() {
  console.log('\n⛔ Shutting down gracefully...');
  server.close();
  await worker.close();
  await reportQueue.close();
  process.exit(0);
}

process.on('SIGTERM', () => { void shutdown(); });
process.on('SIGINT',  () => { void shutdown(); });
