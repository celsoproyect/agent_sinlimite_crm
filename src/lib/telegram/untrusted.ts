// ============================================================
// Text the owner assistant reads but did not get from the owner:
// customer names and notes (some saved by the customer-facing AI from
// what a customer typed), Google Calendar titles (anyone can invite the
// owner to an event), catalog/KB text. It goes to the model as data, so
// it is flattened to one line and capped: no newlines to fake a new
// "system" paragraph, no control characters, no walls of text.
// ============================================================

/** One line, control characters removed, at most `max` characters
 *  (an ellipsis marks a cut). Non-strings and blanks → null. */
export function untrustedText(value: unknown, max = 200): string | null {
  if (typeof value !== 'string') return null
  const flat = value
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
    // Bidi overrides and other invisible format characters (keeps the
    // zero-width joiner that glues emoji together).
    .replace(/\p{Cf}/gu, (c) => (c === '‍' ? c : ''))
    .replace(/\s+/g, ' ')
    .trim()
  if (!flat) return null
  return flat.length > max ? `${flat.slice(0, Math.max(1, max - 1)).trimEnd()}…` : flat
}
