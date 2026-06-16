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
// Crash-recovery tests
//
// These tests simulate process crashes by directly manipulating the database
// and then verifying that a new Worker correctly recovers stalled jobs.
// ─────────────────────────────────────────────────────────────────────────────

let tempDir: string;
let dbPath:  string;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let queue:   any;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

beforeEach(() => {
  if (!sqliteAvailable) return;
  tempDir = mkdtempSync(join(tmpdir(), 'qb-crash'));
  dbPath  = join(tempDir, 'crash.db');
  queue   = new Queue('crash-test', { dbPath });
});

afterEach(async () => {
  if (!sqliteAvailable) return;
  if (queue) await queue.close();
  rmSync(tempDir, { recursive: true, force: true });
});

describe.skipIf(!sqliteAvailable)('Stall recovery', () => {
  it('recovers an active job whose worker died (simulated)', async () => {
    // 1. Add a job and mark it as 'active' with a fake worker ID + stale start
    const job = await queue.add('simulate-crash', { important: true });

    // Directly manipulate the DB as if a worker started but never finished
    const staleStartTime = Date.now() - 60_000; // 60s ago — well past lockDuration
    queue['_storage'].rawDb.prepare(`
      UPDATE jobs
      SET status = 'active', worker_id = 'dead-worker-999',
          started_at = ?, updated_at = ?
      WHERE id = ?
    `).run(staleStartTime, staleStartTime, job.id);

    // Verify it looks active
    const activeJob = await queue.getJob(job.id);
    expect(activeJob?.status).toBe('active');

    // 2. Start a new Worker with a very short lockDuration so it detects stall quickly
    let recovered = false;
    const worker = new Worker('crash-test', async () => {
      recovered = true;
      return { recovered: true };
    }, {
      dbPath,
      lockDuration: 5_000,   // job started 60s ago → will be stalled
      stalledInterval: 100,   // check every 100ms
      pollInterval: 100,
    });

    worker.on('stalled:recovered', (count: number) => {
      expect(count).toBe(1);
    });

    // 3. Wait for stall detection + processing
    await sleep(500);

    const finalJob = await queue.getJob(job.id);
    expect(finalJob?.status).toBe('completed');
    expect(recovered).toBe(true);

    await worker.close(true);
  });

  it('does not recover jobs that are still within lockDuration', async () => {
    const job = await queue.add('fresh-active', {});

    // Mark as active RIGHT NOW (not stale)
    queue['_storage'].rawDb.prepare(`
      UPDATE jobs SET status = 'active', worker_id = 'still-alive', started_at = ?, updated_at = ?
      WHERE id = ?
    `).run(Date.now(), Date.now(), job.id);

    const worker = new Worker('crash-test', async () => true, {
      dbPath,
      lockDuration:    60_000, // 60s — job is brand new, should not be touched
      stalledInterval: 100,
      pollInterval:    1_000,
    });

    await sleep(300);
    const found = await queue.getJob(job.id);
    expect(found?.status).toBe('active'); // still active — not yet stalled

    await worker.close(true);
  });

  it('recovers multiple stalled jobs in one sweep', async () => {
    const stalledAt = Date.now() - 120_000;

    // Create 5 jobs and mark all as stale active
    const jobIds = await Promise.all(
      Array.from({ length: 5 }, () => queue.add('multi-stall', {}))
    ).then((jobs: any[]) => jobs.map((j: any) => j.id));

    for (const id of jobIds) {
      queue['_storage'].rawDb.prepare(`
        UPDATE jobs SET status = 'active', worker_id = 'dead', started_at = ?, updated_at = ?
        WHERE id = ?
      `).run(stalledAt, stalledAt, id);
    }

    const recoveredCount = { val: 0 };
    const processedIds: string[] = [];

    const worker = new Worker('crash-test', async (job: any) => {
      processedIds.push(job.id);
      return true;
    }, {
      dbPath,
      lockDuration:    5_000,
      stalledInterval: 100,
      pollInterval:    100,
      concurrency:     5,
    });

    worker.on('stalled:recovered', (count: number) => { recoveredCount.val += count; });

    await sleep(600);

    expect(recoveredCount.val).toBe(5);
    expect(processedIds).toHaveLength(5);

    await worker.close(true);
  });
});

describe.skipIf(!sqliteAvailable)('Idempotency / at-least-once delivery', () => {
  it('processes a job at least once even after simulated crash mid-flight', async () => {
    // Add a job
    const job = await queue.add('critical-payment', {
      userId: 'user-123',
      amount: 500,
    });

    // Simulate: mark it active with stale time (worker died mid-processing)
    queue['_storage'].rawDb.prepare(`
      UPDATE jobs SET status = 'active', worker_id = 'dead-123',
        started_at = ?, updated_at = ?
      WHERE id = ?
    `).run(Date.now() - 60_000, Date.now() - 60_000, job.id);

    let executionCount = 0;
    const worker = new Worker('crash-test', async () => {
      executionCount++;
      return { done: true };
    }, {
      dbPath,
      lockDuration:    5_000,
      stalledInterval: 100,
      pollInterval:    100,
    });

    await sleep(500);

    // Job must have been processed at least once
    expect(executionCount).toBeGreaterThanOrEqual(1);

    const finalJob = await queue.getJob(job.id);
    expect(finalJob?.status).toBe('completed');

    await worker.close(true);
  });
});
