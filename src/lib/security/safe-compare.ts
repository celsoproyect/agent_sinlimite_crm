import { createHash, timingSafeEqual } from 'node:crypto'

/**
 * Constant-time string comparison for secrets (webhook verify tokens,
 * shared secrets). Both sides are hashed first so inputs of different
 * lengths compare in the same time and never throw. Missing/empty
 * values never match.
 */
export function safeEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false
  const ha = createHash('sha256').update(a, 'utf8').digest()
  const hb = createHash('sha256').update(b, 'utf8').digest()
  return timingSafeEqual(ha, hb)
}
