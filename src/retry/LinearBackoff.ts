// ─────────────────────────────────────────────────────────────────────────────
// Linear Backoff
//
// Formula: baseDelay × attempt
// Good for predictable, human-readable retry schedules (e.g. 5s, 10s, 15s)
// ─────────────────────────────────────────────────────────────────────────────

import { MAX_RETRY_DELAY_MS } from './ExponentialBackoff';

/**
 * @param attempt   - Number of attempts already made (1-based)
 * @param baseDelay - Increment per attempt in milliseconds
 */
export function linearDelay(attempt: number, baseDelay = 5_000): number {
  return Math.min(baseDelay * attempt, MAX_RETRY_DELAY_MS);
}
