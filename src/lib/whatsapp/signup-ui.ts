// ============================================================
// Pure, client-safe pieces of the "Conecta tu WhatsApp" flow shared by
// onboarding and Canales → WhatsApp (src/components/whatsapp/): which
// option starts selected, how Meta's and our server's failures become a
// human message, the hint for the step a customer abandoned, and how the
// connected number is shown. No React here, so it's unit-tested directly.
// ============================================================

export type ConnectOption = 'coexistence' | 'new'

/** idle → opening (Meta's window) → processing (code received) → connected | cancelled | error */
export type ConnectPhase = 'idle' | 'opening' | 'processing' | 'connected' | 'cancelled' | 'error'

/** Each one has its own human text in WhatsAppConnect.errors.<kind>. */
export type FailureKind =
  | 'popup_blocked'
  | 'sdk_failed'
  | 'already_on_whatsapp'
  | 'meta_permissions'
  | 'phone_taken'
  | 'other_number_connected'
  | 'choose_phone'
  | 'register_failed'
  | 'coexistence_disabled'
  | 'not_configured'
  | 'meta_incomplete'
  | 'generic'

export const FAILURE_KINDS: readonly FailureKind[] = [
  'popup_blocked',
  'sdk_failed',
  'already_on_whatsapp',
  'meta_permissions',
  'phone_taken',
  'other_number_connected',
  'choose_phone',
  'register_failed',
  'coexistence_disabled',
  'not_configured',
  'meta_incomplete',
  'generic',
]

export const PROCESSING_STEPS = ['verifying', 'connecting', 'activating'] as const
export type ProcessingStep = (typeof PROCESSING_STEPS)[number]

export type CancelHint = 'business' | 'phone' | 'verification' | 'login'
export const CANCEL_HINTS: readonly CancelHint[] = ['business', 'phone', 'verification', 'login']

/** "Ya uso WhatsApp Business" when Coexistence is on, else "Usar un número nuevo". */
export function initialOption(coexistenceEnabled: boolean): ConnectOption {
  return coexistenceEnabled ? 'coexistence' : 'new'
}

/** Options in display order, with whether each can be picked. */
export function connectOptions(coexistenceEnabled: boolean): { value: ConnectOption; disabled: boolean }[] {
  return [
    { value: 'coexistence', disabled: !coexistenceEnabled },
    { value: 'new', disabled: false },
  ]
}

/**
 * Keyboard move inside the radio group (arrows wrap, disabled options are
 * skipped). Returns the option to select, or null when nothing changes.
 */
export function nextOption(
  options: { value: ConnectOption; disabled: boolean }[],
  current: ConnectOption,
  key: string,
): ConnectOption | null {
  const enabled = options.filter((o) => !o.disabled).map((o) => o.value)
  if (enabled.length === 0) return null
  const forward = key === 'ArrowDown' || key === 'ArrowRight'
  const backward = key === 'ArrowUp' || key === 'ArrowLeft'
  if (key === 'Home') return enabled[0]
  if (key === 'End') return enabled[enabled.length - 1]
  if (!forward && !backward) return null
  const at = enabled.indexOf(current)
  if (at === -1) return enabled[0]
  const next = enabled[(at + (forward ? 1 : enabled.length - 1)) % enabled.length]
  return next === current ? null : next
}

export const isValidPin = (pin: string) => /^\d{6}$/.test(pin)

// Meta's wording when the number already lives on WhatsApp (Messenger app
// or another account). Matched on Meta's English text and our own codes.
const ALREADY_ON_WHATSAPP_RE =
  /already (?:registered|in use|exists|on whatsapp|has (?:a )?whatsapp)|registered (?:with|on|to) (?:another |a )?whatsapp|number is (?:currently )?in use|ya (?:está|esta) (?:registrado|en uso)/i
const PERMISSIONS_RE = /\(#(?:10|200)\)|permission|not authori[sz]ed|does not have (?:the )?(?:capability|access)/i
const PERMISSION_CODES = new Set([10, 200, 294])

const SERVER_KINDS: Partial<Record<string, FailureKind>> = {
  phone_taken: 'phone_taken',
  other_number_connected: 'other_number_connected',
  choose_phone: 'choose_phone',
  coexistence_disabled: 'coexistence_disabled',
  not_configured: 'not_configured',
  module_disabled: 'not_configured',
}

/**
 * A failure from Meta's window (ERROR event: its code and message) or from
 * /complete (`error` key, `meta_code`, technical `message`) → the human
 * message to show. The raw text is never shown, only logged.
 */
export function classifyFailure(input: {
  error?: string | null
  metaCode?: number | string | null
  message?: string | null
}): FailureKind {
  const message = input.message ?? ''
  const code = typeof input.metaCode === 'string' ? Number(input.metaCode) : input.metaCode
  if (ALREADY_ON_WHATSAPP_RE.test(message)) return 'already_on_whatsapp'
  const known = input.error ? SERVER_KINDS[input.error] : undefined
  if (known) return known
  if ((code != null && PERMISSION_CODES.has(code)) || PERMISSIONS_RE.test(message)) return 'meta_permissions'
  if (input.error === 'register_failed') return 'register_failed'
  return 'generic'
}

/**
 * Meta reports where the customer closed the window (CANCEL's
 * current_step). Some steps deserve a hint; others get none.
 */
export function cancelHint(currentStep: string | null | undefined): CancelHint | null {
  const step = (currentStep ?? '').toUpperCase()
  if (!step) return null
  if (/VERIF|OTP|CODE/.test(step)) return 'verification'
  if (/PHONE|NUMBER/.test(step)) return 'phone'
  if (/BUSINESS|PORTFOLIO|WABA|ACCOUNT|PROFILE/.test(step)) return 'business'
  if (/LOGIN|AUTH|PERMISSION|CONSENT/.test(step)) return 'login'
  return null
}

/**
 * FB.login answered with no code and Meta posted nothing: a quick answer
 * means the browser never opened the window (blocked popup); a slow one,
 * that the customer closed it.
 */
export const POPUP_BLOCKED_MS = 1500
export function looksLikePopupBlocked(elapsedMs: number, gotMetaEvent: boolean): boolean {
  return !gotMetaEvent && elapsedMs < POPUP_BLOCKED_MS
}

/** "+1 829-805-9191" → "+1 829 805 9191". */
export function formatPhoneNumber(display: string | null | undefined): string | null {
  const raw = (display ?? '').trim()
  if (!raw) return null
  const spaced = raw
    .replace(/[-.()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return spaced.startsWith('+') ? spaced : `+${spaced}`
}

/**
 * What to do once FB.login answered with a code, given the last Meta
 * session event: go on to /complete only with FINISH. A code with no FINISH
 * (typically "Continuar con tu configuración anterior" skipped the steps)
 * is `meta_incomplete`, never the generic error.
 */
export type CodeOutcome =
  | { kind: 'finish' }
  | { kind: 'cancelled'; hint: CancelHint | null }
  | { kind: 'error'; failure: FailureKind }

export function outcomeAfterCode(
  event:
    | { kind: 'finish' }
    | { kind: 'finish_coexistence' }
    | { kind: 'cancel'; currentStep?: string | null }
    | { kind: 'error'; errorCode?: string | number | null; errorMessage?: string | null }
    | null,
): CodeOutcome {
  if (!event) return { kind: 'error', failure: 'meta_incomplete' }
  if (event.kind === 'finish' || event.kind === 'finish_coexistence') return { kind: 'finish' }
  if (event.kind === 'cancel') return { kind: 'cancelled', hint: cancelHint(event.currentStep) }
  return { kind: 'error', failure: classifyFailure({ metaCode: event.errorCode, message: event.errorMessage }) }
}

/** What the PIN field keeps of what was typed or pasted: digits only, at most 6. */
export function sanitizePin(value: string): string {
  return value.replace(/\D/g, '').slice(0, 6)
}
