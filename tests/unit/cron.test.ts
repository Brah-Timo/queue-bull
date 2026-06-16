import { describe, it, expect } from 'vitest';
import { parseCron, nextRun, isValidCron, CronParseError } from '../../src/utils/cron';

describe('parseCron', () => {
  it('parses wildcard expression', () => {
    const c = parseCron('* * * * *');
    expect(c.minutes.size).toBe(60);
    expect(c.hours.size).toBe(24);
    expect(c.months.size).toBe(12);
  });

  it('parses step expression */5', () => {
    const c = parseCron('*/5 * * * *');
    expect([...c.minutes]).toEqual([0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]);
  });

  it('parses range expression 9-17', () => {
    const c = parseCron('0 9-17 * * *');
    expect([...c.hours]).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17]);
  });

  it('parses comma-separated list', () => {
    const c = parseCron('0 0 1,15 * *');
    expect([...c.days]).toEqual([1, 15]);
  });

  it('parses named months', () => {
    const c = parseCron('0 0 * jan,dec *');
    expect([...c.months]).toContain(1);
    expect([...c.months]).toContain(12);
    expect(c.months.size).toBe(2);
  });

  it('parses named weekdays', () => {
    const c = parseCron('0 0 * * mon-fri');
    expect([...c.weekdays]).toEqual([1, 2, 3, 4, 5]);
  });

  it('throws for wrong field count', () => {
    expect(() => parseCron('* * *')).toThrow(CronParseError);
  });

  it('throws for out-of-range value', () => {
    expect(() => parseCron('60 * * * *')).toThrow(CronParseError);
  });
});

describe('nextRun', () => {
  it('returns a future date', () => {
    const cron = parseCron('* * * * *');
    const next = nextRun(cron, new Date());
    expect(next).not.toBeNull();
    expect(next!.getTime()).toBeGreaterThan(Date.now());
  });

  it('advances by exactly 1 minute for * * * * *', () => {
    const ref  = new Date('2024-06-15T10:30:00.000Z');
    const cron = parseCron('* * * * *');
    const next = nextRun(cron, ref);
    expect(next?.toISOString()).toBe('2024-06-15T10:31:00.000Z');
  });

  it('returns correct time for 0 9 * * 1 (Monday 09:00)', () => {
    // June 15 2024 is a Saturday
    const ref  = new Date('2024-06-15T00:00:00.000Z');
    const cron = parseCron('0 9 * * 1');
    const next = nextRun(cron, ref);
    expect(next).not.toBeNull();
    // next Monday is June 17
    expect(next!.getUTCDay()).toBe(1); // Monday
    expect(next!.getUTCHours()).toBe(9);
    expect(next!.getUTCMinutes()).toBe(0);
  });
});

describe('isValidCron', () => {
  it('accepts valid expressions', () => {
    expect(isValidCron('* * * * *')).toBe(true);
    expect(isValidCron('0 9 * * 1-5')).toBe(true);
    expect(isValidCron('*/15 * * * *')).toBe(true);
  });

  it('rejects invalid expressions', () => {
    expect(isValidCron('not a cron')).toBe(false);
    expect(isValidCron('99 * * * *')).toBe(false);
    expect(isValidCron('')).toBe(false);
  });
});
