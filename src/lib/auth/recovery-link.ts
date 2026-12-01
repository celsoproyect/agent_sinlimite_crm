// ============================================================
// What a password-recovery link brought to /reset-password. Pure.
//
// The reset email is requested with the implicit flow (forgot-password
// page), so Supabase's link lands with the session in the URL fragment
// (#access_token=…&refresh_token=…&type=recovery) and works in ANY browser
// or device — the PKCE flow needed the verifier cookie of the browser that
// asked for the email, and failed (back to /login) everywhere else.
// Also accepted:
//   - ?token_hash=…&type=recovery, when the Supabase "Reset password"
//     template links straight here (verified only when the form is sent,
//     so a mail scanner that opens the link doesn't burn it);
//   - Supabase's error redirect (#error_code=otp_expired… or ?error=…),
//     and /auth/callback's own ?error=link;
//   - nothing: a session already in cookies (older PKCE emails exchanged
//     by /auth/callback) decides.
// ============================================================

export type RecoveryLink =
  | { kind: 'tokens'; accessToken: string; refreshToken: string }
  | { kind: 'token_hash'; tokenHash: string }
  | { kind: 'error'; reason: 'expired' | 'invalid' }
  | { kind: 'none' }

function params(raw: string): URLSearchParams {
  return new URLSearchParams(raw.replace(/^[#?]/, ''))
}

const EXPIRED_CODES = new Set(['otp_expired', 'flow_state_expired', 'flow_state_not_found', 'expired'])

function errorFrom(p: URLSearchParams): RecoveryLink | null {
  const code = p.get('error_code') ?? p.get('error')
  if (!code) return null
  return { kind: 'error', reason: EXPIRED_CODES.has(code) ? 'expired' : 'invalid' }
}

export function parseRecoveryLink(hash: string, search: string): RecoveryLink {
  const h = params(hash)
  const q = params(search)

  const hashError = errorFrom(h)
  if (hashError) return hashError

  const accessToken = h.get('access_token')
  const refreshToken = h.get('refresh_token')
  if (accessToken && refreshToken) return { kind: 'tokens', accessToken, refreshToken }

  const tokenHash = q.get('token_hash')
  if (tokenHash && (q.get('type') ?? 'recovery') === 'recovery') return { kind: 'token_hash', tokenHash }

  return errorFrom(q) ?? { kind: 'none' }
}

/** /auth/callback: the reason to hand /reset-password when a recovery link
 *  can't make a session there (no verifier in this browser, expired code). */
export function callbackRecoveryError(errorCode: string | null, exchangeCode?: string | null): 'expired' | 'link' {
  const code = errorCode ?? exchangeCode ?? ''
  return EXPIRED_CODES.has(code) ? 'expired' : 'link'
}
