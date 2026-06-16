import { bench, describe } from 'vitest';
import { SQLiteAdapter } from '../../src/storage/SQLiteAdapter';
import { generateId }    from '../../src/utils/id';
import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

// ─────────────────────────────────────────────────────────────────────────────
// Throughput benchmarks
//
// Run with: npm run bench
// ─────────────────────────────────────────────────────────────────────────────

const tempDir = mkdtempSync(join(tmpdir(), 'qb-bench'));
const adapter = new SQLiteAdapter(join(tempDir, 'bench.db'));
adapter.ensureQueue('bench');

function makeRow(id = generateId()) {
  const now = Date.now();
  return {
    id,
    queueName:        'bench',
    name:             'benchJob',
    data:             '{"payload":true}',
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
  };
}

describe('SQLiteAdapter throughput', () => {
  bench('single job insert', () => {
    adapter.insertJob(makeRow());
  });

  bench('bulk insert 100 jobs', () => {
    const rows = Array.from({ length: 100 }, () => makeRow());
    adapter.insertJobsBulk(rows);
  });

  bench('claimJobs (10 at once)', () => {
    // Pre-insert some waiting jobs to claim
    const rows = Array.from({ length: 10 }, () => makeRow());
    adapter.insertJobsBulk(rows);
    adapter.claimJobs('bench', 10, 'bench-worker', Date.now());
  });

  bench('getJobCounts', () => {
    adapter.getJobCounts('bench');
  });
});
