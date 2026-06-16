// ─────────────────────────────────────────────────────────────────────────────
// Exponential Backoff with full-jitter
//
// Formula: min(MAX, baseDelay × 2^attempt) × random(0.75, 1.25)
//
// The jitter spreads retries across time when many jobs fail simultaneously,
// preventing the "thundering herd" problem — hundreds of jobs all retrying
// at the exact same millisecond.
// ─────────────────────────────────────────────────────────────────────────────

export const MAX_RETRY_DELAY_MS = 60 * 60 * 1_000; // 1 hour hard cap

/**
 * Calculate the backoff delay before the next retry attempt.
 *
 * @param attempt   - Number of attempts already made (1-based for first retry)
 * @param baseDelay - Base delay in milliseconds (default: 1000)
 * @returns         Delay in milliseconds with jitter applied
 *
 * @example
 * exponentialDelay(1, 1000) // ~2000ms  (1st retry)
 * exponentialDelay(2, 1000) // ~4000ms  (2nd retry)
 * exponentialDelay(3, 1000) // ~8000ms  (3rd retry)
 * exponentialDelay(4, 1000) // ~16000ms (4th retry)
 */
export function exponentialDelay(attempt: number, baseDelay = 1_000): number {
  const exp = baseDelay * Math.pow(2, attempt);
  // ±25% jitter
  const jitter = exp * 0.25 * (Math.random() * 2 - 1);
  return Math.min(Math.round(exp + jitter), MAX_RETRY_DELAY_MS);
}

/**
 * Jitter variant: pure random delay between 0 and cap — best for bursty
 * traffic where all retries should be maximally spread.
 */
export function fullJitterDelay(attempt: number, baseDelay = 1_000): number {
  const cap = Math.min(baseDelay * Math.pow(2, attempt), MAX_RETRY_DELAY_MS);
  return Math.round(Math.random() * cap);
}
