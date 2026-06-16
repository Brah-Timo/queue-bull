# Changelog

All notable changes to `queue-bull` will be documented here.

This project adheres to [Semantic Versioning](https://semver.org/).

---

## [1.0.0] — 2026-06-15

### 🎉 Initial Release

#### Core Features
- **Queue** class with `add()`, `addBulk()`, `getJob()`, `getJobs()`, `getJobCounts()`, `pause()`, `resume()`, `clean()`, `obliterate()`, `retryJob()`, `drain()`, `close()`
- **Worker** class with configurable `concurrency`, `pollInterval`, `lockDuration`, crash recovery via stall detection
- **Scheduler** class with 5-field cron expression support, `every()`, `pause()`, `resume()`, `list()`
- **QueueEvents** cross-process observable event bus backed by the `job_events` table

#### Storage
- SQLite adapter with WAL mode for 50,000+ inserts/second
- Atomic job claiming via `UPDATE … WHERE id IN (SELECT …) RETURNING *`
- Automatic schema migrations with version tracking
- TTL-based auto-expiry of job results

#### Retry Strategies
- `exponential` — delay × 2^attempt with ±25% jitter (thundering-herd safe)
- `linear` — delay × attempt (predictable, human-readable schedule)  
- `none` — immediate retry without waiting
- `smart` *(Pro)* — error-type-aware strategy selection

#### TypeScript
- Full TypeScript source with strict mode enabled
- Generic job types: `Queue<TData>`, `Worker<TData, TResult>`, `Job<TData, TResult>`
- Dual CJS + ESM build output

#### Pro Dashboard
- Hono-powered REST API with Basic Auth
- Single-page dashboard with real-time stats, job lists, retry-on-click
- Per-job audit trail, progress tracking, error detail with stack traces

#### Developer Experience
- Zero external runtime dependencies (only `better-sqlite3`)
- `removeOnComplete` / `removeOnFail` per-job auto-cleanup flags
- `job.updateProgress()`, `job.log()`, `job.discard()` in-processor helpers
- Comprehensive unit + integration test suite
- Throughput benchmarks

---

## Upcoming in 1.1.0

- [ ] PostgreSQL storage adapter (same API, different backend)
- [ ] Bun + Deno support
- [ ] Rate limiting (Pro)
- [ ] Webhook notifications (Pro)
- [ ] Prometheus metrics exporter (Pro)
- [ ] `QueueEvents` long-poll endpoint for SSE-based live updates
