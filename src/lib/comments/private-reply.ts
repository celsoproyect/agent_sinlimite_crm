// ============================================================
// Meta's private-reply rules, shared by Instagram comments
// (src/lib/instagram/comments.ts) and Facebook Page comments
// (src/lib/messenger/comments.ts):
//
//   - one private reply per comment (`recipient: { comment_id }`),
//   - only within 7 days of the comment being written,
//   - anything after it only once the person answers (that opens the
//     normal 24-hour window).
//
// Pure helpers, no I/O.
// ============================================================

/** Meta allows a private reply up to 7 days after the comment. */
export const PRIVATE_REPLY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000
/**
 * We stop one hour before Meta's deadline: the comment's own time is
 * sometimes only known as the webhook's delivery time, and a queued reply
 * may sit a few minutes before it goes.
 */
export const PRIVATE_REPLY_SAFETY_MS = 60 * 60 * 1000

/** A webhook time (Meta sends seconds on `entry.time`, ms on messaging) or ISO string → ms. */
export function toEpochMs(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null
    return value < 1e12 ? value * 1000 : value
  }
  // Facebook's `created_time` comes as a unix number too, sometimes as a string.
  if (/^\d+$/.test(value)) return toEpochMs(Number(value))
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? null : ms
}

/**
 * Whether a private reply to a comment written at `commentAt` can still go.
 * Unknown time → true (the webhook is near real time; Meta refuses it
 * anyway if it's too late).
 */
export function canStillReplyPrivately(
  commentAt: number | string | null | undefined,
  now: number = Date.now(),
): boolean {
  const at = toEpochMs(commentAt)
  if (at === null) return true
  return now - at < PRIVATE_REPLY_WINDOW_MS - PRIVATE_REPLY_SAFETY_MS
}

/**
 * Meta answered and refused the request (HTTP 4xx), so nothing reached the
 * person and a different single private reply may still go. A network
 * error, a timeout or a 5xx doesn't say whether the first one arrived:
 * never send a second one then.
 */
export function isMetaRefusal(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  const status = (err as { status?: unknown }).status
  return typeof status === 'number' && status >= 400 && status < 500
}

export const EXPIRED_PRIVATE_REPLY_ERROR = 'Pasaron los 7 días que Meta permite para responder en privado a un comentario.'
