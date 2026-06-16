/**
 * queue-bull — Basic Usage Example
 *
 * Run with:
 *   npx ts-node --transpile-only examples/basic/index.ts
 */

import { Queue, Worker, Scheduler } from '../../src/index';

// ── 1. Create a queue ─────────────────────────────────────────────────────────

const emailQueue = new Queue('emails', {
  dbPath: '/tmp/queue-bull-example.db',
  defaultJobOptions: {
    attempts: 3,
    retryStrategy: 'exponential',
    retryDelay: 1_000,
  },
});

// ── 2. Add jobs ───────────────────────────────────────────────────────────────

async function main() {
  console.log('🐂 queue-bull basic example\n');

  // Enqueue a single job
  const job1 = await emailQueue.add('sendWelcome', {
    to: 'alice@example.com',
    name: 'Alice',
  });
  console.log(`✅ Added job: ${job1.id} (${job1.status})`);

  // Enqueue a high-priority job
  const job2 = await emailQueue.add(
    'sendAlert',
    { to: 'ops@example.com', message: 'Server CPU high' },
    { priority: 100 }
  );
  console.log(`⚡ Added priority job: ${job2.id} (priority=100)`);

  // Enqueue a delayed job (runs after 5 seconds)
  const job3 = await emailQueue.add(
    'sendReminder',
    { to: 'bob@example.com' },
    { delay: 5_000 }
  );
  console.log(`⏰ Added delayed job: ${job3.id} (runs in 5s)`);

  // Bulk add 10 jobs in a single transaction
  const bulkJobs = await emailQueue.addBulk(
    Array.from({ length: 10 }, (_, i) => ({
      name: 'sendNewsletter',
      data: { to: `user${i}@example.com`, edition: 42 },
    }))
  );
  console.log(`📦 Bulk-added ${bulkJobs.length} jobs\n`);

  // ── 3. Start a Worker ───────────────────────────────────────────────────────

  const worker = new Worker<{ to: string; name?: string }>(
    'emails',
    async (job) => {
      // Simulate async work
      job.log(`Processing: ${job.name} → ${job.data.to}`);
      job.updateProgress(50);

      await new Promise<void>((r) => setTimeout(r, 50));

      job.updateProgress(100);
      return { sentAt: new Date().toISOString(), to: job.data.to };
    },
    {
      dbPath: '/tmp/queue-bull-example.db',
      concurrency: 3,
      pollInterval: 200,
    }
  );

  worker.on('job:completed', (job, result) => {
    console.log(`✅ [${job.name}] ${(result as { to: string }).to}`);
  });

  worker.on('job:failed', (job, err) => {
    console.error(`❌ [${job.name}] Failed: ${err.message}`);
  });

  worker.on('job:retrying', (job, err, delay) => {
    console.log(`🔄 [${job.name}] Retrying in ${delay}ms: ${err.message}`);
  });

  // ── 4. Scheduler example ────────────────────────────────────────────────────

  const scheduler = new Scheduler(emailQueue, {
    dbPath: '/tmp/queue-bull-example.db',
    tickInterval: 5_000,
  });

  // Every minute (in production — shortened for demo)
  await scheduler.every('emails', 'sendDigest', '* * * * *', {
    data: { type: 'daily-digest' },
  });

  console.log('⏱  Scheduler running (cron: every minute)\n');

  // ── 5. Monitor stats ────────────────────────────────────────────────────────

  await emailQueue.drain(200);
  const counts = await emailQueue.getJobCounts();
  console.log('\n📊 Queue stats after drain:', counts);

  // ── 6. Shutdown ─────────────────────────────────────────────────────────────

  await scheduler.close();
  await worker.close();
  await emailQueue.close();

  console.log('\n🏁 Done — all resources closed');
}

main().catch(console.error);
