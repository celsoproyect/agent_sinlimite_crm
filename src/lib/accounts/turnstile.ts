// Cloudflare Turnstile (the public signup's captcha, migration 088).
// Keys come from the environment, read at runtime so the Docker image
// doesn't need them baked in:
//   TURNSTILE_SITE_KEY   — public, served to the signup page
//   TURNSTILE_SECRET_KEY — server only, verifies the token

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify'

export function turnstileSiteKey(): string {
  return process.env.TURNSTILE_SITE_KEY?.trim() ?? ''
}

export function captchaConfigured(): boolean {
  return Boolean(turnstileSiteKey() && process.env.TURNSTILE_SECRET_KEY?.trim())
}

export interface TurnstileOutcome {
  ok: boolean
  codes: string[]
}

/** Read Cloudflare's siteverify answer. Pure. */
export function parseTurnstileResponse(body: unknown): TurnstileOutcome {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const codes = Array.isArray(b['error-codes'])
    ? (b['error-codes'] as unknown[]).filter((c): c is string => typeof c === 'string')
    : []
  return { ok: b.success === true, codes }
}

/** Verify a widget token with Cloudflare. Fails closed. */
export async function verifyTurnstile(token: string, ip?: string): Promise<TurnstileOutcome> {
  const secret = process.env.TURNSTILE_SECRET_KEY?.trim()
  if (!secret) return { ok: false, codes: ['missing-secret'] }
  if (!token || token.length > 2048) return { ok: false, codes: ['missing-input-response'] }
  const form = new URLSearchParams({ secret, response: token })
  if (ip && ip !== 'unknown') form.set('remoteip', ip)
  try {
    const res = await fetch(VERIFY_URL, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(8000),
    })
    return parseTurnstileResponse(await res.json().catch(() => null))
  } catch (err) {
    console.error('[turnstile] verify failed:', err)
    return { ok: false, codes: ['network-error'] }
  }
}
