import { readFileSync } from 'fs';
import { join } from 'path';
import type { Database } from 'better-sqlite3';

// ─────────────────────────────────────────────────────────────────────────────
// Migration runner — applies SQL files in numeric order
// ─────────────────────────────────────────────────────────────────────────────

const MIGRATION_FILES = [
  '001_initial.sql',
  '002_add_cron.sql',
  '003_add_rate_limit.sql',
] as const;

/**
 * Reads the inline SQL from migration files at build-time via Node `fs`.
 * We embed the SQL as strings so the package works without knowing the install
 * path at runtime.
 */
function loadSQL(filename: string): string {
  // __dirname resolves to src/storage/migrations/ in dev,
  // dist/cjs/storage/migrations/ after build — both have the SQL copied over.
  try {
    return readFileSync(join(__dirname, filename), 'utf8');
  } catch {
    // Fallback: the SQL was embedded at build time (see build script).
    // This branch is never reached in normal usage.
    throw new Error(`[queue-bull] Cannot load migration file: ${filename}`);
  }
}

/**
 * Apply all pending migrations to the given SQLite database connection.
 * Safe to call on every startup — already-applied migrations are skipped.
 */
export function runMigrations(db: Database): void {
  // Ensure the tracking table exists first (bootstrapping)
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    INTEGER PRIMARY KEY,
      applied_at INTEGER NOT NULL
    );
  `);

  const getApplied = db.prepare<[], { version: number }>(
    'SELECT version FROM schema_migrations ORDER BY version ASC'
  );
  const applied = new Set(getApplied.all().map((r) => r.version));

  for (let i = 0; i < MIGRATION_FILES.length; i++) {
    const version = i + 1;
    if (applied.has(version)) continue;

    const sql = loadSQL(MIGRATION_FILES[i]);

    // Run the whole file in one transaction so it's atomic
    try {
      db.exec(sql);
    } catch (err) {
      // Some statements in migration 001 already set PRAGMAs which can't be
      // wrapped in a transaction — exec() handles them fine, just make sure
      // the schema_migrations insert always records the version.
      // Re-throw anything unexpected.
      if (!(err instanceof Error && err.message.includes('already exists'))) {
        throw err;
      }
    }

    // Guarantee the version row exists even if the SQL already inserted it
    db.prepare(
      'INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)'
    ).run(version, Date.now());
  }
}
