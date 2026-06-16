import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

// Skip the entire suite when the native better-sqlite3 addon is unavailable
// (ERR_DLOPEN_FAILED — wrong platform / Node version). Run `npm install` to rebuild.
const sqliteAvailable = (globalThis as Record<string, unknown>).__SQLITE_AVAILABLE__ !== false;

// Lazy-loaded to avoid import-time crash when the addon is missing
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let SQLiteAdapter: any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let generateId: any;
if (sqliteAvailable) {
  beforeAll(async () => {
    ({ SQLiteAdapter } = await import('../../src/storage/SQLiteAdapter'));
    ({ generateId }    = await import('../../src/utils/id'));
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

let tempDir: string;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let adapter: any;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function makeJobParams(overrides: Record<string, any> = {}) {
  const now = Date.now();
  return {
    id:               generateId(),
    queueName:        'test-queue',
    name:             'testJob',
    data:             JSON.stringify({ hello: 'world' }),
    status:           'waiting' as const,
    priority:         0,
    attempts:         0,
    maxAttempts:      3,
    retryStrategy:    'exponential' as const,
    retryDelay:       1000,
    createdAt:        now,
    updatedAt:        now,
    delayedUntil:     null,
    groupId:          null,
    parentId:         null,
    ttl:              null,
    removeOnComplete: 0,
    removeOnFail:     0,
    ...overrides,
  };
}

beforeEach(() => {
  if (!sqliteAvailable) return;
  tempDir = mkdtempSync(join(tmpdir(), 'qb-test'));
  adapter = new SQLiteAdapter(join(tempDir, 'test.db'));
  adapter.ensureQueue('test-queue');
});

afterEach(() => {
  if (!sqliteAvailable) return;
  adapter?.close();
  rmSync(tempDir, { recursive: true, force: true });
});

// ─────────────────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────────────────

describe.skipIf(!sqliteAvailable)('SQLiteAdapter.insertJob', () => {
  it('persists a job and returns it', () => {
    const params = makeJobParams();
    const job = adapter.insertJob(params);
    expect(job.id).toBe(params.id);
    expect(job.name).toBe('testJob');
    expect(job.status).toBe('waiting');
    expect(job.data).toEqual({ hello: 'world' });
  });

  it('stores dates as epoch ms and parses them back to Date objects', () => {
    const params = makeJobParams();
    const job = adapter.insertJob(params);
    expect(job.createdAt).toBeInstanceOf(Date);
    expect(job.createdAt.getTime()).toBeCloseTo(params.createdAt, -2);
  });
});

describe.skipIf(!sqliteAvailable)('SQLiteAdapter.getJobById', () => {
  it('returns null for non-existent ID', () => {
    expect(adapter.getJobById('does-not-exist')).toBeNull();
  });

  it('returns the correct job', () => {
    const params = makeJobParams({ name: 'findMe' });
    adapter.insertJob(params);
    const found = adapter.getJobById(params.id);
    expect(found?.name).toBe('findMe');
  });
});

describe.skipIf(!sqliteAvailable)('SQLiteAdapter.claimJobs', () => {
  it('atomically claims waiting jobs', () => {
    const ids = [generateId(), generateId(), generateId()];
    for (const id of ids) adapter.insertJob(makeJobParams({ id }));

    const claimed = adapter.claimJobs('test-queue', 2, 'worker-1', Date.now());
    expect(claimed).toHaveLength(2);
    expect(claimed.every((j: any) => j.status === 'active')).toBe(true);
  });

  it('respects priority ordering', () => {
    adapter.insertJob(makeJobParams({ id: 'low',  priority: 0   }));
    adapter.insertJob(makeJobParams({ id: 'high', priority: 100 }));

    const claimed = adapter.claimJobs('test-queue', 1, 'w', Date.now());
    expect(claimed[0].id).toBe('high');
  });

  it('does not claim delayed jobs that are not yet due', () => {
    const futureMs = Date.now() + 60_000;
    adapter.insertJob(makeJobParams({
      id: 'delayed-job', status: 'delayed', delayedUntil: futureMs,
    }));
    const claimed = adapter.claimJobs('test-queue', 10, 'w', Date.now());
    expect(claimed.find((j: any) => j.id === 'delayed-job')).toBeUndefined();
  });

  it('does not double-claim the same job from concurrent calls', () => {
    adapter.insertJob(makeJobParams({ id: 'solo' }));

    const batch1 = adapter.claimJobs('test-queue', 5, 'worker-A', Date.now());
    const batch2 = adapter.claimJobs('test-queue', 5, 'worker-B', Date.now());

    const allClaimed = [...batch1, ...batch2].filter((j: any) => j.id === 'solo');
    expect(allClaimed).toHaveLength(1);
    expect(allClaimed[0].workerId).toBe('worker-A'); // first claimer wins
  });
});

describe.skipIf(!sqliteAvailable)('SQLiteAdapter.markCompleted', () => {
  it('updates status and result', () => {
    const p = makeJobParams();
    adapter.insertJob(p);
    adapter.claimJobs('test-queue', 1, 'w', Date.now());
    adapter.markCompleted(p.id, JSON.stringify({ ok: true }));

    const job = adapter.getJobById(p.id);
    expect(job.status).toBe('completed');
    expect(job.result).toEqual({ ok: true });
    expect(job.completedAt).toBeInstanceOf(Date);
  });
});

describe.skipIf(!sqliteAvailable)('SQLiteAdapter.markFailed', () => {
  it('records error info', () => {
    const p = makeJobParams();
    adapter.insertJob(p);
    adapter.markFailed(p.id, 'Something broke', 'Error: Something broke\n  at test.ts:1');

    const job = adapter.getJobById(p.id);
    expect(job.status).toBe('failed');
    expect(job.lastError).toBe('Something broke');
    expect(job.errorStack).toContain('Error:');
  });
});

describe.skipIf(!sqliteAvailable)('SQLiteAdapter.markForRetry', () => {
  it('sets status to delayed with future timestamp', () => {
    const p = makeJobParams();
    adapter.insertJob(p);
    const retryAt = Date.now() + 5_000;
    adapter.markForRetry(p.id, 1, 'Timeout', 'stack', retryAt);

    const job = adapter.getJobById(p.id);
    expect(job.status).toBe('delayed');
    expect(job.attempts).toBe(1);
    expect(job.delayedUntil.getTime()).toBeCloseTo(retryAt, -2);
  });
});

describe.skipIf(!sqliteAvailable)('SQLiteAdapter.recoverStalledJobs', () => {
  it('resets active jobs older than threshold', () => {
    const p = makeJobParams();
    adapter.insertJob(p);
    // Claim it
    adapter.claimJobs('test-queue', 1, 'dead-worker', Date.now());
    // Simulate stall: threshold set to future so all active are stalled
    const recovered = adapter.recoverStalledJobs('test-queue', Date.now() + 1_000);

    expect(recovered).toBe(1);
    expect(adapter.getJobById(p.id).status).toBe('waiting');
  });
});

describe.skipIf(!sqliteAvailable)('SQLiteAdapter.getJobCounts', () => {
  it('returns correct counts per status', () => {
    // Insert two waiting + one that we immediately complete
    adapter.insertJob(makeJobParams({ id: 'w1', status: 'waiting' }));
    adapter.insertJob(makeJobParams({ id: 'w2', status: 'waiting' }));

    // Insert + claim a specific ID, then mark it completed
    const p = makeJobParams({ id: 'will-complete' });
    adapter.insertJob(p);
    // Claim ONLY the specific job by using a unique worker ID and limit=1
    // then directly mark it active so we can control which one completes
    adapter.rawDb.prepare(
      `UPDATE jobs SET status='active', worker_id='w', started_at=?, updated_at=? WHERE id=?`
    ).run(Date.now(), Date.now(), p.id);
    adapter.markCompleted(p.id, '{}');

    const counts = adapter.getJobCounts('test-queue');
    expect(counts['waiting']).toBe(2);
    expect(counts['completed']).toBe(1);
  });
});

describe.skipIf(!sqliteAvailable)('SQLiteAdapter.insertJobsBulk', () => {
  it('inserts all jobs in one transaction', () => {
    const rows = Array.from({ length: 50 }, () => makeJobParams({ id: generateId() }));
    const inserted = adapter.insertJobsBulk(rows);
    expect(inserted).toHaveLength(50);

    const counts = adapter.getJobCounts('test-queue');
    expect(counts['waiting']).toBe(50);
  });
});
