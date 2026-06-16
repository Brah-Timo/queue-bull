import { randomBytes } from 'crypto';

// ─────────────────────────────────────────────────────────────────────────────
// Unique ID generator — UUID v4 compatible, no external dependency
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Generates a RFC-4122 v4 UUID using Node's built-in crypto.randomBytes.
 * Faster than Math.random() and cryptographically secure.
 *
 * @example
 * generateId() // => '550e8400-e29b-41d4-a716-446655440000'
 */
export function generateId(): string {
  const bytes = randomBytes(16);

  // Set version (4) and variant bits per RFC 4122
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = bytes.toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}

/**
 * Short 8-char alphanumeric ID — useful for worker IDs and internal refs
 * where full UUIDs are overkill.
 */
export function shortId(): string {
  return randomBytes(6).toString('base64url').slice(0, 8);
}
