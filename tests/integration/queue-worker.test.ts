import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

// Skip entire suite when better-sqlite3 native addon is unavailable (ERR_DLOPEN_FAILED).
// Run `npm install` in the queue-bull directory to rebuild the native addon.
const sqliteAvailable = (globalThis as Record<string, unknown>).__SQLITE_AVAILABLE__ !== false;

// Lazy-load so the native addon is never touched when the suite is skipped
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let Queue:  any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let Worker: any;
if (sqliteAvailable) {
  beforeAll(async () => {
    ({ Queue }  = await import('../../src/core/Queue'));
    ({ Worker } = await import('../../src/core/Worker'));
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

let tempDir: string;
let dbPath:  string;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let queue:   any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let worker:  any;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

beforeEach(() => {
  if (!sqliteAvailable) return;
  tempDir = mkdtempSync(join(tmpdir(), 'qb-int'));
  dbPath  = join(tempDir, 'test.db');
  queue   = new Queue('integration', { dbPath, maxCompletedJobs: 100, maxFailedJobs: 50 });
});

afterEach(async () => {
  if (!sqliteAvailable) return;
  if (worker) await worker.close(true);
  if (queue)  await queue.close();
  rmSync(tempDir, { recursive: true, force: true });
});

// ─────────────────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────────────────

describe.skipIf(!sqliteAvailable)('Queue + Worker full flow', () => {
  it('processes a simple job end-to-end', async () => {
    const results: unknown[] = [];

    worker = new Worker('integration', async (job: any) => {
      const r = { processed: true, data: job.data };
      results.push(r);
      return r;
    }, { dbPath, pollInterval: 50, concurrency: 1 });

    await queue.add('test', { value: 42 });
    await queue.drain(100);

    expect(results).toHaveLength(1);
    const counts = await queue.getJobCounts();
    expect(counts['completed']).toBe(1);
    expect(counts['waiting']).toBe(0);
  });

  it('handles concurrent processing up to concurrency limit', async () => {
    const inFlight = { max: 0, current: 0 };

    worker = new Worker('integration', async () => {
      inFlight.current++;
      inFlight.max = Math.max(inFlight.max, inFlight.current);
      await sleep(30);
      inFlight.current--;
      return true;
    }, { dbPath, pollInterval: 20, concurrency: 4 });

    await queue.addBulk(
      Array.from({ length: 8 }, (_: unknown, i: number) => ({ name: 'job', data: { i } }))
    );

    await queue.drain(200);
    expect(inFlight.max).toBeLessThanOrEqual(4);
    expect(inFlight.max).toBeGreaterThan(1); // did parallelise
  });

  it('retries a failing job and eventually completes', async () => {
    let callCount = 0;

    worker = new Worker('integration', async () => {
      callCount++;
      if (callCount < 2) throw new Error('Temporary failure');
      return { ok: true };
    }, { dbPath, pollInterval: 50, concurrency: 1 });

    await queue.add('retry-test', { val: 1 }, {
      attempts: 3, retryStrategy: 'none',
    });

    // drain waits until queue is empty — no separate timeout needed
    await queue.drain(2000);
    expect(callCount).toBe(2);

    const counts = await queue.getJobCounts();
    expect(counts['completed']).toBe(1);
    expect(counts['failed']).toBe(0);
  });

  it('marks a job as permanently failed after exhausting attempts', async () => {
    const failedJobs: string[] = [];

    worker = new Worker('integration', async () => {
      throw new Error('Always fails');
    }, { dbPath, pollInterval: 50, concurrency: 1 });

    worker.on('job:failed', (job: any) => failedJobs.push(job.id));

    await queue.add('will-fail', {}, { attempts: 2, retryStrategy: 'none' });

    // Wait for the job:failed event instead of a fixed sleep
    await new Promise<void>((resolve) => {
      if (failedJobs.length > 0) { resolve(); return; }
      worker.on('job:failed', () => resolve());
      setTimeout(resolve, 3000); // safety timeout
    });

    const counts = await queue.getJobCounts();
    expect(counts['failed']).toBe(1);
  });

  it('respects priority ordering', async () => {
    const processed: number[] = [];

    worker = new Worker('integration', async (job: any) => {
      processed.push((job.data as { p: number }).p);
      return true;
    }, { dbPath, pollInterval: 50, concurrency: 1 });

    // Add low-priority first, high-priority second
    await queue.add('p', { p: 0 },   { priority: 0   });
    await queue.add('p', { p: 100 }, { priority: 100 });
    await queue.add('p', { p: 50 },  { priority: 50  });

    await queue.drain(500);

    // Should be processed in descending priority order
    expect(processed[0]).toBe(100);
    expect(processed[1]).toBe(50);
    expect(processed[2]).toBe(0);
  });

  it('processes delayed jobs only after their delay', async () => {
    const processed: number[] = [];
    let resolveProcessed!: () => void;
    const processedPromise = new Promise<void>((r) => { resolveProcessed = r; });

    worker = new Worker('integration', async (_job: unknown) => {
      processed.push(Date.now());
      resolveProcessed();
      return true;
    }, { dbPath, pollInterval: 50, concurrency: 1 });

    const before = Date.now();
    await queue.add('delayed', {}, { delay: 300 });

    // Job should NOT run immediately
    await sleep(50);
    expect(processed).toHaveLength(0);

    // Wait for the processor to signal completion (up to 3s)
    await Promise.race([
      processedPromise,
      sleep(3000),
    ]);

    expect(processed).toHaveLength(1);
    expect(processed[0]).toBeGreaterThanOrEqual(before + 250);
  });

  it('updates progress and emits progress events', async () => {
    const progressValues: number[] = [];

    worker = new Worker('integration', async (job: any) => {
      job.updateProgress(25);
      job.updateProgress(50);
      job.updateProgress(100);
      return true;
    }, { dbPath, pollInterval: 50, concurrency: 1 });

    worker.on('job:progress', (_: unknown, progress: number) => progressValues.push(progress));

    await queue.add('progress-test', {});
    await queue.drain(300);

    expect(progressValues).toContain(25);
    expect(progressValues).toContain(50);
    expect(progressValues).toContain(100);
  });

  it('bulk-adds jobs efficiently', async () => {
    let completed = 0;
    worker = new Worker('integration', async () => { completed++; return true; },
      { dbPath, pollInterval: 50, concurrency: 10 });

    const COUNT = 100;
    const start = Date.now();
    await queue.addBulk(
      Array.from({ length: COUNT }, (_: unknown, i: number) => ({ name: 'bulk', data: { i } }))
    );
    const insertTime = Date.now() - start;

    await queue.drain(3_000);
    expect(completed).toBe(COUNT);
    // Bulk insert of 100 jobs should be fast
    expect(insertTime).toBeLessThan(500);
  });
});

describe.skipIf(!sqliteAvailable)('Queue control', () => {
  it('pauses and resumes job processing', async () => {
    let processed = 0;

    worker = new Worker('integration', async () => { processed++; return true; },
      { dbPath, pollInterval: 50, concurrency: 1 });

    await queue.pause();
    await queue.add('paused-job', {});

    await sleep(200);
    expect(processed).toBe(0); // paused — worker should not pick up

    await queue.resume();
    await queue.drain(500);
    expect(processed).toBe(1);
  });

  it('retryJob resets a failed job to waiting', async () => {
    let calls = 0;
    worker = new Worker('integration', async () => {
      calls++;
      if (calls === 1) throw new Error('fail once');
      return true;
    }, { dbPath, pollInterval: 50, concurrency: 1 });

    const job = await queue.add('retry-me', {}, { attempts: 1, retryStrategy: 'none' });
    await sleep(300);

    // Should be failed now
    let found = await queue.getJob(job.id);
    expect(found?.status).toBe('failed');

    // Manually retry
    await queue.retryJob(job.id);
    await queue.drain(300);

    found = await queue.getJob(job.id);
    expect(found?.status).toBe('completed');
  });
});
