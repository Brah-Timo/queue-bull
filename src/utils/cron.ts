// ─────────────────────────────────────────────────────────────────────────────
// Minimal cron expression parser & next-run calculator
// Supports standard 5-field cron: minute hour day month weekday
// No external dependency — keeps bundle lean.
// ─────────────────────────────────────────────────────────────────────────────

export class CronParseError extends Error {
  constructor(message: string) {
    super(`[queue-bull/cron] ${message}`);
    this.name = 'CronParseError';
  }
}

// ─── Field ranges ────────────────────────────────────────────────────────────

const FIELD_RANGES: Record<number, { min: number; max: number }> = {
  0: { min: 0, max: 59 },   // minute
  1: { min: 0, max: 23 },   // hour
  2: { min: 1, max: 31 },   // day-of-month
  3: { min: 1, max: 12 },   // month
  4: { min: 0, max: 6 },    // day-of-week (0 = Sunday)
};

const MONTH_NAMES: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

const DOW_NAMES: Record<string, number> = {
  sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6,
};

// ─── Parsed representation ───────────────────────────────────────────────────

type FieldSet = Set<number>;

export interface ParsedCron {
  minutes:  FieldSet;
  hours:    FieldSet;
  days:     FieldSet;
  months:   FieldSet;
  weekdays: FieldSet;
}

// ─── Parser ──────────────────────────────────────────────────────────────────

function parseField(raw: string, fieldIndex: number): FieldSet {
  const { min, max } = FIELD_RANGES[fieldIndex];
  const result = new Set<number>();

  // Handle alias names for month and weekday
  const nameMap = fieldIndex === 3 ? MONTH_NAMES : fieldIndex === 4 ? DOW_NAMES : null;
  let expr = raw.toLowerCase();
  if (nameMap) {
    for (const [name, num] of Object.entries(nameMap)) {
      expr = expr.replace(new RegExp(name, 'g'), String(num));
    }
  }

  // Wildcard
  if (expr === '*') {
    for (let v = min; v <= max; v++) result.add(v);
    return result;
  }

  for (const part of expr.split(',')) {
    // Step: */5 or 1-5/2
    const stepMatch = part.match(/^(.+)\/(\d+)$/);
    if (stepMatch) {
      const step = parseInt(stepMatch[2], 10);
      const rangePart = stepMatch[1];
      let start = min;
      let end = max;
      if (rangePart !== '*') {
        const dash = rangePart.indexOf('-');
        if (dash !== -1) {
          start = parseInt(rangePart.slice(0, dash), 10);
          end   = parseInt(rangePart.slice(dash + 1), 10);
        } else {
          start = parseInt(rangePart, 10);
          end   = max;
        }
      }
      if (step <= 0) throw new CronParseError(`Invalid step value: ${step}`);
      for (let v = start; v <= end; v += step) result.add(v);
      continue;
    }

    // Range: 1-5
    if (part.includes('-')) {
      const [rawStart, rawEnd] = part.split('-');
      const s = parseInt(rawStart, 10);
      const e = parseInt(rawEnd, 10);
      for (let v = s; v <= e; v++) result.add(v);
      continue;
    }

    // Exact value
    const n = parseInt(part, 10);
    if (isNaN(n)) throw new CronParseError(`Unexpected token '${part}' in field ${fieldIndex}`);
    result.add(n);
  }

  // Validate range
  for (const v of result) {
    if (v < min || v > max) {
      throw new CronParseError(`Value ${v} out of range [${min},${max}] in field ${fieldIndex}`);
    }
  }

  return result;
}

/**
 * Parse a 5-field cron expression.
 * @example parse('*\/5 * * * *')
 */
export function parseCron(expression: string): ParsedCron {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new CronParseError(
      `Expected 5 fields, got ${fields.length} in: "${expression}"`
    );
  }

  return {
    minutes:  parseField(fields[0], 0),
    hours:    parseField(fields[1], 1),
    days:     parseField(fields[2], 2),
    months:   parseField(fields[3], 3),
    weekdays: parseField(fields[4], 4),
  };
}

// ─── Next-run calculator ─────────────────────────────────────────────────────

/**
 * Compute the next Date at which a parsed cron expression fires,
 * strictly AFTER the given `after` timestamp.
 * Returns null if no match is found within 4 years (likely an impossible expr).
 */
export function nextRun(cron: ParsedCron, after: Date = new Date()): Date | null {
  // Work in UTC throughout so results are timezone-independent.
  // Start 1 minute after the reference time (truncate to whole minute).
  let ms = after.getTime();
  ms = Math.floor(ms / 60_000) * 60_000 + 60_000; // next whole minute

  const LIMIT = after.getTime() + 4 * 365 * 24 * 60 * 60 * 1000;

  while (ms < LIMIT) {
    const d = new Date(ms);

    // UTC field accessors
    const month   = d.getUTCMonth() + 1; // 1–12
    const day     = d.getUTCDate();       // 1–31
    const weekday = d.getUTCDay();        // 0 Sunday … 6 Saturday
    const hour    = d.getUTCHours();      // 0–23
    const minute  = d.getUTCMinutes();    // 0–59

    if (!cron.months.has(month)) {
      // Skip to the 1st of next month at 00:00 UTC
      const next = new Date(ms);
      next.setUTCMonth(next.getUTCMonth() + 1, 1);
      next.setUTCHours(0, 0, 0, 0);
      ms = next.getTime();
      continue;
    }
    if (!cron.days.has(day) || !cron.weekdays.has(weekday)) {
      // Skip to next day at 00:00 UTC
      const next = new Date(ms);
      next.setUTCDate(next.getUTCDate() + 1);
      next.setUTCHours(0, 0, 0, 0);
      ms = next.getTime();
      continue;
    }
    if (!cron.hours.has(hour)) {
      // Skip to next hour at :00 UTC
      const next = new Date(ms);
      next.setUTCHours(next.getUTCHours() + 1, 0, 0, 0);
      ms = next.getTime();
      continue;
    }
    if (!cron.minutes.has(minute)) {
      ms += 60_000; // advance by 1 minute
      continue;
    }
    return new Date(ms);
  }

  return null;
}

/**
 * Convenience: parse an expression and return the next run Date after `after`.
 */
export function nextRunFromExpression(expression: string, after?: Date): Date | null {
  return nextRun(parseCron(expression), after);
}

/** Validate a cron expression without computing next run. */
export function isValidCron(expression: string): boolean {
  try {
    parseCron(expression);
    return true;
  } catch {
    return false;
  }
}
