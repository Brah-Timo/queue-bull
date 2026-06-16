import type { RetryStrategy } from '../types/Job';
import { exponentialDelay } from './ExponentialBackoff';
import { linearDelay }      from './LinearBackoff';

// ─────────────────────────────────────────────────────────────────────────────
// Central retry-delay dispatcher
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Compute the delay before the next retry based on the chosen strategy.
 *
 * @param strategy  - Which algorithm to use
 * @param attempt   - Number of attempts already made (1-based)
 * @param baseDelay - Base delay in milliseconds
 */
export function getRetryDelay(
  strategy: RetryStrategy,
  attempt: number,
  baseDelay: number
): number {
  switch (strategy) {
    case 'exponential':
      return exponentialDelay(attempt, baseDelay);
    case 'linear':
      return linearDelay(attempt, baseDelay);
    case 'none':
      return 0;
    case 'smart':
      // SmartRetry delegates here after error analysis — falls back to exponential
      return exponentialDelay(attempt, baseDelay);
    default:
      return exponentialDelay(attempt, baseDelay);
  }
}
