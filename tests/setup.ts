/**
 * Vitest global setup: check whether the better-sqlite3 native addon can be
 * loaded AND instantiated before any test file tries to use it.
 *
 * Two failure modes are handled:
 *  1. ERR_DLOPEN_FAILED on import — addon binary not present or wrong platform
 *  2. Error on `new Database()` — binary loads but is compiled for wrong
 *     Node.js version or CPU architecture (e.g. error 193 on Windows)
 *
 * Sets the globalThis.__SQLITE_AVAILABLE__ flag so tests can call
 * `describe.skipIf(!globalThis.__SQLITE_AVAILABLE__)` to skip gracefully.
 *
 * If the addon is missing / compiled for the wrong platform, run:
 *   npm install   (triggers the postinstall rebuild)
 */

declare global {
  // eslint-disable-next-line no-var
  var __SQLITE_AVAILABLE__: boolean;
}

try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const Database = require('better-sqlite3') as new (path: string) => { close(): void };
  // Actually open an in-memory database to detect arch/version mismatches
  // (loading the .node file may succeed while instantiation fails with error 193)
  const db = new Database(':memory:');
  db.close();
  globalThis.__SQLITE_AVAILABLE__ = true;
} catch {
  globalThis.__SQLITE_AVAILABLE__ = false;
  console.warn(
    '\n⚠️  better-sqlite3 native addon could not be loaded or instantiated.\n' +
    '   SQLite-dependent tests will be SKIPPED.\n' +
    '   Fix: run  npm install  in the queue-bull directory to rebuild the addon.\n',
  );
}
