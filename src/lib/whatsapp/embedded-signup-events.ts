// WA_EMBEDDED_SIGNUP session events (window "message" from Meta's popup).
// Pure and dependency-free so the browser and the server share it.

export type SignupEvent =
  | {
      kind: 'finish'
      wabaId: string
      phoneNumberId: string | null
      businessId: string | null
      coexistence: false
    }
  | {
      kind: 'finish_coexistence'
      wabaId: string
      phoneNumberId: string | null
      businessId: string | null
      coexistence: true
    }
  | { kind: 'cancel'; currentStep: string | null }
  | { kind: 'error'; errorCode: string | null; errorMessage: string; sessionId: string | null }

/** Only messages from facebook.com (or a subdomain) over https count. */
export function isFacebookOrigin(origin: string): boolean {
  try {
    const url = new URL(origin)
    if (url.protocol !== 'https:') return false
    return url.hostname === 'facebook.com' || url.hostname.endsWith('.facebook.com')
  } catch {
    return false
  }
}

export function str(v: unknown): string | null {
  if (typeof v === 'string' && v.trim()) return v.trim()
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  return null
}

/**
 * Parse one window "message" event. Returns null for anything that is
 * not a WA_EMBEDDED_SIGNUP event from facebook.com (the SDK also posts
 * plain-string and other messages).
 */
export function parseSignupMessage(origin: string, data: unknown): SignupEvent | null {
  if (!isFacebookOrigin(origin)) return null
  let payload: unknown = data
  if (typeof data === 'string') {
    try {
      payload = JSON.parse(data)
    } catch {
      return null
    }
  }
  if (!payload || typeof payload !== 'object') return null
  const p = payload as { type?: unknown; event?: unknown; data?: unknown }
  if (p.type !== 'WA_EMBEDDED_SIGNUP') return null
  const d = (p.data && typeof p.data === 'object' ? p.data : {}) as Record<string, unknown>
  const event = typeof p.event === 'string' ? p.event : ''

  const errorMessage = str(d.error_message)
  if (event === 'ERROR' || (event === 'CANCEL' && errorMessage)) {
    return {
      kind: 'error',
      errorCode: str(d.error_code) ?? str(d.error_id),
      errorMessage: errorMessage ?? 'Embedded Signup error',
      sessionId: str(d.session_id),
    }
  }
  if (event === 'CANCEL') return { kind: 'cancel', currentStep: str(d.current_step) }

  const wabaId = str(d.waba_id)
  if (!wabaId) return null
  const common = { wabaId, phoneNumberId: str(d.phone_number_id), businessId: str(d.business_id) }
  if (event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') {
    return { kind: 'finish_coexistence', ...common, coexistence: true }
  }
  if (event === 'FINISH' || event === 'FINISH_ONLY_WABA') {
    return { kind: 'finish', ...common, coexistence: false }
  }
  return null
}

