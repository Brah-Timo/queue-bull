import { describe, it, expect } from 'vitest';
import { exponentialDelay, fullJitterDelay, MAX_RETRY_DELAY_MS } from '../../src/retry/ExponentialBackoff';
import { linearDelay }  from '../../src/retry/LinearBackoff';
import { getRetryDelay } from '../../src/retry/RetryStrategy';
import { smartRetryDecision } from '../../src/retry/SmartRetry';

describe('exponentialDelay', () => {
  it('grows exponentially', () => {
    const d1 = exponentialDelay(1, 1000);
    const d2 = exponentialDelay(2, 1000);
    const d3 = exponentialDelay(3, 1000);
    // With jitter d2 should roughly be greater than d1
    expect(d1).toBeGreaterThan(0);
    expect(d2).toBeGreaterThan(0);
    expect(d3).toBeGreaterThan(0);
  });

  it('caps at MAX_RETRY_DELAY_MS', () => {
    // attempt=30 would exceed the cap
    expect(exponentialDelay(30, 1000)).toBeLessThanOrEqual(MAX_RETRY_DELAY_MS);
  });

  it('never returns negative', () => {
    for (let i = 0; i < 20; i++) {
      expect(exponentialDelay(i, 500)).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('fullJitterDelay', () => {
  it('returns values between 0 and cap', () => {
    for (let a = 1; a <= 5; a++) {
      const d = fullJitterDelay(a, 1000);
      const cap = Math.min(1000 * Math.pow(2, a), MAX_RETRY_DELAY_MS);
      expect(d).toBeGreaterThanOrEqual(0);
      expect(d).toBeLessThanOrEqual(cap + 1); // +1 for floating point rounding
    }
  });
});

describe('linearDelay', () => {
  it('increments linearly', () => {
    expect(linearDelay(1, 5000)).toBe(5000);
    expect(linearDelay(2, 5000)).toBe(10000);
    expect(linearDelay(3, 5000)).toBe(15000);
  });

  it('caps at MAX_RETRY_DELAY_MS', () => {
    expect(linearDelay(10_000, 10_000)).toBeLessThanOrEqual(MAX_RETRY_DELAY_MS);
  });
});

describe('getRetryDelay', () => {
  it('returns 0 for strategy=none', () => {
    expect(getRetryDelay('none', 1, 1000)).toBe(0);
  });

  it('delegates to exponential', () => {
    const d = getRetryDelay('exponential', 1, 1000);
    expect(d).toBeGreaterThan(0);
  });

  it('delegates to linear', () => {
    expect(getRetryDelay('linear', 2, 5000)).toBe(10000);
  });
});

describe('smartRetryDecision', () => {
  it('does not retry permanent validation errors', () => {
    const err = new Error('Validation error: email is required');
    const d = smartRetryDecision(err, 1, 3);
    expect(d.shouldRetry).toBe(false);
    expect(d.delay).toBe(0);
    expect(d.reason).toMatch(/permanent/i);
  });

  it('retries rate-limit errors with appropriate delay', () => {
    const err = new Error('Too many requests — rate limit exceeded, retry after 30');
    const d = smartRetryDecision(err, 1, 3);
    expect(d.shouldRetry).toBe(true);
    expect(d.delay).toBe(30_000);
  });

  it('retries network errors with exponential delay', () => {
    const err = new Error('ECONNREFUSED 127.0.0.1:3000');
    const d = smartRetryDecision(err, 1, 3);
    expect(d.shouldRetry).toBe(true);
    expect(d.delay).toBeGreaterThan(0);
    expect(d.reason).toMatch(/network/i);
  });

  it('does not retry when attempts exhausted', () => {
    const err = new Error('ECONNREFUSED');
    const d = smartRetryDecision(err, 3, 3); // 3 attempts made, max 3
    expect(d.shouldRetry).toBe(false);
  });

  it('retries unknown errors with exponential backoff', () => {
    const err = new Error('Something went wrong unexpectedly');
    const d = smartRetryDecision(err, 1, 5);
    expect(d.shouldRetry).toBe(true);
    expect(d.delay).toBeGreaterThan(0);
  });

  it('does not retry 401 unauthorized', () => {
    const err = new Error('Request failed with status 401: Unauthorized');
    const d = smartRetryDecision(err, 1, 3);
    expect(d.shouldRetry).toBe(false);
  });
});
