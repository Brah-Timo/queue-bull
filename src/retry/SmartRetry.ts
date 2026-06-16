import { exponentialDelay, MAX_RETRY_DELAY_MS } from './ExponentialBackoff';
import { linearDelay }                          from './LinearBackoff';

// ─────────────────────────────────────────────────────────────────────────────
// SmartRetry — Pro feature
//
// Analyses the thrown Error and picks the optimal retry strategy:
//
//   Permanent errors    → no retry (validation, not-found, auth failures)
//   Rate-limit errors   → wait for the Retry-After window
//   Network / timeout   → exponential backoff (server may be overloaded)
//   Database / 5xx      → linear backoff  (temporary server-side issue)
//   Unknown             → exponential backoff (safe default)
// ─────────────────────────────────────────────────────────────────────────────

export interface SmartRetryDecision {
  shouldRetry: boolean;
  delay: number;
  reason: string;
}

// ── Pattern tables ────────────────────────────────────────────────────────────

const PERMANENT_PATTERNS = [
  /validation[\s_-]?error/i,
  /invalid[\s_-]?data/i,
  /not[\s_-]?found/i,
  /does not exist/i,
  /unauthorized/i,
  /forbidden/i,
  /access denied/i,
  /bad request/i,
  /schema violation/i,
  /cannot be null/i,
  /unique constraint/i,
] as const;

const RATE_LIMIT_PATTERNS = [
  /rate[\s_-]?limit/i,
  /too many requests/i,
  /429/,
  /quota exceeded/i,
  /throttl/i,
] as const;

const NETWORK_PATTERNS = [
  /econnrefused/i,
  /econnreset/i,
  /etimedout/i,
  /esockettimedout/i,
  /enotfound/i,
  /enetunreach/i,
  /network[\s_-]?error/i,
  /socket[\s_-]?hang/i,
  /connection[\s_-]?closed/i,
  /connection[\s_-]?refused/i,
  /request[\s_-]?timed[\s_-]?out/i,
  /fetch[\s_-]?failed/i,
] as const;

const SERVER_ERROR_PATTERNS = [
  /internal server error/i,
  /500/,
  /502/,
  /503/,
  /504/,
  /database[\s_-]?error/i,
  /sql[\s_-]?error/i,
  /deadlock/i,
  /lock timeout/i,
] as const;

// ─────────────────────────────────────────────────────────────────────────────

function matchesAny(message: string, patterns: ReadonlyArray<RegExp>): boolean {
  return patterns.some((p) => p.test(message));
}

/**
 * Parse a `Retry-After` value from an error message.
 * Supports both delta-seconds ("retry after 60") and HTTP-date formats.
 * Returns the delay in ms, or `null` if not found.
 */
function parseRetryAfter(message: string): number | null {
  // Delta seconds: "retry after 30" or "retry-after: 30"
  const deltaMatch = message.match(/retry[\s_-]?after[:\s]+(\d+)/i);
  if (deltaMatch) {
    return parseInt(deltaMatch[1], 10) * 1_000;
  }

  // X-RateLimit-Reset header value (epoch seconds sometimes embedded in errors)
  const resetMatch = message.match(/x-ratelimit-reset[:\s]+(\d{10,})/i);
  if (resetMatch) {
    const resetEpoch = parseInt(resetMatch[1], 10);
    const nowSec = Math.floor(Date.now() / 1_000);
    const delta = resetEpoch - nowSec;
    if (delta > 0 && delta < 3_600) return delta * 1_000;
  }

  return null;
}

// ─────────────────────────────────────────────────────────────────────────────

/**
 * Decide whether and how to retry a job based on the error it threw.
 *
 * @param error       - The error caught from the processor
 * @param attempt     - Number of attempts already made (1-based)
 * @param maxAttempts - Hard cap on retries for this job
 * @param baseDelay   - Base delay used when no specific window is extracted
 */
export function smartRetryDecision(
  error: Error,
  attempt: number,
  maxAttempts: number,
  baseDelay = 1_000
): SmartRetryDecision {
  const message = `${error.message} ${error.name ?? ''}`;
  const attemptsLeft = maxAttempts - attempt;

  // ── 1. Permanent errors — never retry ──────────────────────────────────────
  if (matchesAny(message, PERMANENT_PATTERNS)) {
    return {
      shouldRetry: false,
      delay: 0,
      reason: `Permanent error — will not retry: ${error.message.slice(0, 80)}`,
    };
  }

  // ── 2. Rate-limit — use extracted window or generous fallback ───────────────
  if (matchesAny(message, RATE_LIMIT_PATTERNS)) {
    const window = parseRetryAfter(message) ?? 60_000;
    const delay = Math.min(window, MAX_RETRY_DELAY_MS);
    return {
      shouldRetry: attemptsLeft > 0,
      delay,
      reason: `Rate limited — waiting ${delay}ms for reset`,
    };
  }

  // ── 3. Network errors — exponential backoff ─────────────────────────────────
  if (matchesAny(message, NETWORK_PATTERNS)) {
    return {
      shouldRetry: attemptsLeft > 0,
      delay: exponentialDelay(attempt, baseDelay * 2), // start a bit higher
      reason: `Network error — exponential backoff: ${error.message.slice(0, 80)}`,
    };
  }

  // ── 4. Server-side / database errors — linear backoff ──────────────────────
  if (matchesAny(message, SERVER_ERROR_PATTERNS)) {
    return {
      shouldRetry: attemptsLeft > 0,
      delay: linearDelay(attempt, baseDelay * 5),
      reason: `Server error — linear backoff: ${error.message.slice(0, 80)}`,
    };
  }

  // ── 5. Unknown — safe default (exponential) ─────────────────────────────────
  return {
    shouldRetry: attemptsLeft > 0,
    delay: exponentialDelay(attempt, baseDelay),
    reason: `Unknown error — default exponential backoff: ${error.message.slice(0, 80)}`,
  };
}
