import { describe, it, expect } from 'vitest';
import { generateId, shortId } from '../../src/utils/id';

describe('generateId', () => {
  it('returns a valid UUID v4 format', () => {
    const id = generateId();
    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    );
  });

  it('generates unique IDs', () => {
    const ids = new Set(Array.from({ length: 10_000 }, () => generateId()));
    expect(ids.size).toBe(10_000);
  });
});

describe('shortId', () => {
  it('returns an 8-character string', () => {
    expect(shortId()).toHaveLength(8);
  });

  it('only contains alphanumeric and base64url safe chars', () => {
    for (let i = 0; i < 100; i++) {
      expect(shortId()).toMatch(/^[A-Za-z0-9_-]{8}$/);
    }
  });
});
