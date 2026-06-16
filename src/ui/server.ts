// ─────────────────────────────────────────────────────────────────────────────
// queue-bull Pro Dashboard — Hono-powered monitoring UI
//
// Usage:
//   import { createDashboard } from 'queue-bull/ui';
//
//   const dashboard = createDashboard({
//     queues: [emailQueue, reportQueue],
//     port: 4000,
//     auth: { username: 'admin', password: 'secret' },
//   });
//
//   await dashboard.start();
//   // → Dashboard available at http://localhost:4000
// ─────────────────────────────────────────────────────────────────────────────

import { Hono }        from 'hono';
import { cors }        from 'hono/cors';
import { logger }      from 'hono/logger';
import { basicAuth }   from 'hono/basic-auth';
import { serve }       from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { join }        from 'path';
import type { Queue }  from '../core/Queue';
import { registerRoutes } from './routes';

// ─────────────────────────────────────────────────────────────────────────────

export interface DashboardOptions {
  /** Queue instances to monitor. */
  queues: Queue[];
  /** TCP port to listen on. Default: 4000 */
  port?: number;
  /** Bind address. Default: '0.0.0.0' */
  hostname?: string;
  /** HTTP Basic Auth credentials. Omit to disable auth (not recommended in prod). */
  auth?: { username: string; password: string };
  /** Refresh interval in milliseconds for the frontend auto-poll. Default: 5000 */
  refreshInterval?: number;
  /** Custom base path prefix (e.g. '/bull'). Default: '' */
  basePath?: string;
}

export interface Dashboard {
  /** Start the HTTP server. Returns the server URL. */
  start(): Promise<string>;
  /** Gracefully shut down the server. */
  stop(): Promise<void>;
  /** The underlying Hono app — mount into your existing server if preferred. */
  app: Hono;
}

// ─────────────────────────────────────────────────────────────────────────────

export function createDashboard(options: DashboardOptions): Dashboard {
  const {
    queues,
    port          = 4000,
    hostname      = '0.0.0.0',
    auth,
    refreshInterval = 5_000,
    basePath      = '',
  } = options;

  if (!queues || queues.length === 0) {
    throw new Error('[queue-bull/dashboard] At least one queue is required');
  }

  const queueMap = new Map(queues.map((q) => [q.name, q]));
  const app = new Hono();

  // ── Global middleware ──────────────────────────────────────────────────────
  app.use('*', logger());
  app.use('/api/*', cors({ origin: '*' }));

  // ── Basic Auth (optional) ──────────────────────────────────────────────────
  if (auth) {
    app.use('*', basicAuth({ username: auth.username, password: auth.password }));
  }

  // ── Inject config for the SPA ─────────────────────────────────────────────
  app.get(`${basePath}/config.js`, (c) =>
    c.text(
      `window.__QB_CONFIG__ = ${JSON.stringify({
        basePath,
        refreshInterval,
        queues: queues.map((q) => q.name),
      })};`,
      200,
      { 'Content-Type': 'application/javascript' }
    )
  );

  // ── REST API ───────────────────────────────────────────────────────────────
  registerRoutes(app, queueMap);

  // ── Serve static dashboard files ───────────────────────────────────────────
  const staticDir = join(__dirname, 'public');
  app.use(`${basePath}/static/*`, serveStatic({ root: staticDir }));

  // ── SPA fallback — serve index.html for all non-API routes ────────────────
  app.get(`${basePath}/*`, serveStatic({ root: staticDir, path: 'index.html' }));
  app.get('/', (c) => c.redirect(`${basePath}/`));

  // ── Server lifecycle ───────────────────────────────────────────────────────
  let serverInstance: ReturnType<typeof serve> | null = null;

  const start = async (): Promise<string> => {
    return new Promise((resolve) => {
      serverInstance = serve(
        { fetch: app.fetch, port, hostname },
        (info) => {
          const url = `http://${info.address}:${info.port}${basePath}`;
          console.log(`📊 queue-bull Dashboard → ${url}`);
          resolve(url);
        }
      );
    });
  };

  const stop = async (): Promise<void> => {
    return new Promise((resolve, reject) => {
      if (!serverInstance) { resolve(); return; }
      serverInstance.close((err) => {
        if (err) reject(err); else resolve();
      });
    });
  };

  return { start, stop, app };
}
