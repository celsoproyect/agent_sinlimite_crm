// ============================================================
// WhatsApp Embedded Signup v4 (Tech Provider) — server side.
//
// Flow (developers.facebook.com → WhatsApp → Embedded Signup):
//   1. The browser opens FB.login with config_id = META_WA_ES_CONFIG_ID
//      (response_type 'code'). Meta posts WA_EMBEDDED_SIGNUP session
//      events to the window (parseSignupMessage) and hands back a code
//      that lives 5 minutes.
//   2. completeEmbeddedSignup exchanges the code server-to-server for a
//      business integration token, subscribes the platform app to the
//      client's WABA, registers the number with the client's PIN (only a
//      NEW number — never a Coexistence one, which stays on the WhatsApp
//      Business app) and stores the token encrypted on the account's
//      whatsapp_config row (one row per account, one account per number).
//   3. For Coexistence, requestCoexistenceSyncs asks Meta for the
//      contacts and the 180-day history (each allowed once, within 24h).
//
// Never logs or returns a token.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { whatsappGraphVersion } from '@/lib/meta/graph'
import { encrypt } from '@/lib/whatsapp/encryption'
import { whatsappAppId, whatsappAppSecret } from '@/lib/whatsapp/app-config'
import { str } from './embedded-signup-events'

type Env = Record<string, string | undefined>

export function graphBase(env: Env = process.env): string {
  return `https://graph.facebook.com/${whatsappGraphVersion(env)}`
}

/** What the browser needs to open Embedded Signup (no secret). */
export function embeddedSignupClientConfig(env: Env = process.env): {
  configured: boolean
  appId: string | null
  configId: string | null
  graphVersion: string
  coexistenceEnabled: boolean
} {
  const appId = whatsappAppId(env) ?? null
  const configId = env.META_WA_ES_CONFIG_ID?.trim() || null
  return {
    configured: !!(appId && configId && whatsappAppSecret(env)),
    appId,
    configId,
    graphVersion: whatsappGraphVersion(env),
    coexistenceEnabled: coexistenceEnabled(env),
  }
}

/**
 * WHATSAPP_COEXISTENCE_ENABLED (default off): whether a number that stays on
 * the WhatsApp Business app may be connected. Off = the option shows as
 * "Próximamente" and /complete refuses it.
 */
export function coexistenceEnabled(env: Env = process.env): boolean {
  return /^(1|true|yes|on)$/i.test(env.WHATSAPP_COEXISTENCE_ENABLED?.trim() ?? '')
}

// Session events posted by Meta's popup live in embedded-signup-events.ts
// (client-safe); re-exported here for the server.
export { isFacebookOrigin, parseSignupMessage, type SignupEvent } from './embedded-signup-events'

// ------------------------------------------------------------
// Session log (whatsapp_signup_sessions, migration 087)
// ------------------------------------------------------------

export type SessionLogEvent =
  // Meta's WA_EMBEDDED_SIGNUP events, as the browser received them.
  | 'finish'
  | 'finish_coexistence'
  | 'cancel'
  | 'error'
  // The server's result of /complete.
  | 'completed'
  | 'failed'
  // Funnel metrics from our own UI (no personal data: `current_step` holds
  // the surface, onboarding|channels, and `coexistence` the option).
  | 'step_viewed'
  | 'option_chosen'
  | 'connect_clicked'
  | 'popup_blocked'
  | 'meta_incomplete'
  | 'skipped'

/** Our own UI events (funnel metrics), as opposed to Meta's. */
export const UI_SESSION_EVENTS: ReadonlySet<SessionLogEvent> = new Set([
  'step_viewed',
  'option_chosen',
  'connect_clicked',
  'popup_blocked',
  'meta_incomplete',
  'skipped',
])
export const SIGNUP_SURFACES = ['onboarding', 'channels'] as const
export type SignupSurface = (typeof SIGNUP_SURFACES)[number]

export interface SessionLogRow {
  accountId: string
  userId: string | null
  event: SessionLogEvent
  wabaId?: string | null
  phoneNumberId?: string | null
  businessId?: string | null
  coexistence?: boolean
  currentStep?: string | null
  errorCode?: string | null
  errorMessage?: string | null
  metaSessionId?: string | null
}

const clip = (v: string | null | undefined, n: number) => (v ? v.slice(0, n) : null)

/** Best-effort: a missing table (before 087) or a failed insert never breaks the signup. */
export async function logSignupSession(db: SupabaseClient, row: SessionLogRow): Promise<boolean> {
  const { error } = await db.from('whatsapp_signup_sessions').insert({
    account_id: row.accountId,
    user_id: row.userId,
    event: row.event,
    waba_id: clip(row.wabaId, 64),
    phone_number_id: clip(row.phoneNumberId, 64),
    business_id: clip(row.businessId, 64),
    coexistence: !!row.coexistence,
    current_step: clip(row.currentStep, 120),
    error_code: clip(row.errorCode, 64),
    error_message: clip(row.errorMessage, 500),
    meta_session_id: clip(row.metaSessionId, 120),
  })
  if (error) {
    if (error.code !== '42P01' && error.code !== 'PGRST205') {
      console.error('[whatsapp/es] session log failed:', error.code)
    }
    return false
  }
  return true
}

// ------------------------------------------------------------
// Graph calls
// ------------------------------------------------------------

export class MetaGraphError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: number | null,
  ) {
    super(message)
  }
}

async function graphFetch(
  url: string,
  init: RequestInit & { token?: string } = {},
): Promise<Record<string, unknown>> {
  const { token, headers, ...rest } = init
  const res = await fetch(url, {
    ...rest,
    headers: {
      ...(headers as Record<string, string> | undefined),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  })
  let body: Record<string, unknown> = {}
  try {
    body = (await res.json()) as Record<string, unknown>
  } catch {
    /* empty */
  }
  const err = body.error as { message?: string; code?: number } | undefined
  if (!res.ok || err) {
    throw new MetaGraphError(err?.message ?? `Meta API error ${res.status}`, res.status, err?.code ?? null)
  }
  return body
}

/** GET /oauth/access_token — the code from FB.login → business integration token. */
export async function exchangeSignupCode(code: string, env: Env = process.env): Promise<string> {
  const appId = whatsappAppId(env)
  const appSecret = whatsappAppSecret(env)
  if (!appId || !appSecret) throw new MetaGraphError('Meta app not configured', 500, null)
  const url = new URL(`${graphBase(env)}/oauth/access_token`)
  url.searchParams.set('client_id', appId)
  url.searchParams.set('client_secret', appSecret)
  url.searchParams.set('code', code)
  const body = await graphFetch(url.toString())
  const token = typeof body.access_token === 'string' ? body.access_token : ''
  if (!token) throw new MetaGraphError('Meta returned no access token', 502, null)
  return token
}

export interface WabaPhone {
  id: string
  displayPhoneNumber: string | null
  verifiedName: string | null
  isOnBizApp: boolean
}

export async function listWabaPhones(wabaId: string, token: string, env: Env = process.env): Promise<WabaPhone[]> {
  const body = await graphFetch(
    `${graphBase(env)}/${encodeURIComponent(wabaId)}/phone_numbers?fields=id,display_phone_number,verified_name,is_on_biz_app`,
    { token },
  )
  const rows = Array.isArray(body.data) ? (body.data as Record<string, unknown>[]) : []
  return rows
    .map((r) => ({
      id: str(r.id) ?? '',
      displayPhoneNumber: str(r.display_phone_number),
      verifiedName: str(r.verified_name),
      isOnBizApp: r.is_on_biz_app === true,
    }))
    .filter((r) => r.id)
}

export async function subscribeAppToWaba(wabaId: string, token: string, env: Env = process.env): Promise<void> {
  await graphFetch(`${graphBase(env)}/${encodeURIComponent(wabaId)}/subscribed_apps`, { method: 'POST', token })
}

export async function registerNumber(
  phoneNumberId: string,
  token: string,
  pin: string,
  env: Env = process.env,
): Promise<void> {
  try {
    await graphFetch(`${graphBase(env)}/${encodeURIComponent(phoneNumberId)}/register`, {
      method: 'POST',
      token,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', pin }),
    })
  } catch (err) {
    // Already registered to this app = done.
    if (err instanceof Error && /already.*registered/i.test(err.message)) return
    throw err
  }
}

export type CoexistenceSyncType = 'smb_app_state_sync' | 'history'

/** POST /{phone}/smb_app_data — once per type, within 24h of onboarding. */
export async function requestSmbAppData(
  phoneNumberId: string,
  token: string,
  syncType: CoexistenceSyncType,
  env: Env = process.env,
): Promise<void> {
  await graphFetch(`${graphBase(env)}/${encodeURIComponent(phoneNumberId)}/smb_app_data`, {
    method: 'POST',
    token,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', sync_type: syncType }),
  })
}

// ------------------------------------------------------------
// Completing the signup
// ------------------------------------------------------------

export interface CompleteSignupInput {
  accountId: string
  userId: string
  code: string
  wabaId: string
  phoneNumberId?: string | null
  businessId?: string | null
  coexistence: boolean
  /** 6 digits; required for a new number, ignored for Coexistence. */
  pin?: string | null
}

export type CompleteSignupErrorCode =
  | 'not_configured'
  | 'invalid_input'
  | 'pin_required'
  | 'exchange_failed'
  | 'no_phone'
  | 'choose_phone'
  | 'phone_taken'
  | 'other_number_connected'
  | 'subscribe_failed'
  | 'register_failed'
  | 'save_failed'
  | 'coexistence_disabled'

export type CompleteSignupResult =
  | {
      ok: true
      phoneNumberId: string
      wabaId: string
      displayPhoneNumber: string | null
      verifiedName: string | null
      coexistence: boolean
      /** Plain token, only for the caller's after() sync; never sent to the browser. */
      token: string
    }
  | {
      ok: false
      status: number
      error: CompleteSignupErrorCode
      /** Technical detail for logs; the browser shows its own human text. */
      message: string
      /** Meta's Graph error code when the failure came from Meta (e.g. 200 = permissions). */
      metaCode?: number | null
    }

const ID_RE = /^\d{5,25}$/

function fail(
  status: number,
  error: CompleteSignupErrorCode,
  message: string,
  metaCode: number | null = null,
): CompleteSignupResult {
  return { ok: false, status, error, message, metaCode }
}

const metaCodeOf = (err: unknown): number | null => (err instanceof MetaGraphError ? err.code : null)

function isMissingColumn(error: { code?: string } | null | undefined): boolean {
  return error?.code === '42703' || error?.code === 'PGRST204'
}

/**
 * Everything after the browser's FINISH event. `db` must be a service-role
 * client: it checks numbers claimed by OTHER accounts, which RLS hides.
 */
export async function completeEmbeddedSignup(
  db: SupabaseClient,
  input: CompleteSignupInput,
  env: Env = process.env,
): Promise<CompleteSignupResult> {
  if (!embeddedSignupClientConfig(env).configured) {
    return fail(503, 'not_configured', 'Embedded Signup is not configured on the server.')
  }
  if (input.coexistence && !coexistenceEnabled(env)) {
    return fail(403, 'coexistence_disabled', 'Coexistence is not enabled (WHATSAPP_COEXISTENCE_ENABLED).')
  }
  const code = input.code?.trim()
  const wabaId = input.wabaId?.trim()
  const requestedPhone = input.phoneNumberId?.trim() || null
  if (!code || code.length > 2048 || !wabaId || !ID_RE.test(wabaId) || (requestedPhone && !ID_RE.test(requestedPhone))) {
    return fail(400, 'invalid_input', 'Missing or invalid code, waba_id or phone_number_id.')
  }
  const pin = input.pin?.trim() || null
  if (!input.coexistence && (!pin || !/^\d{6}$/.test(pin))) {
    return fail(400, 'pin_required', 'A new number needs a 6-digit PIN.')
  }

  // 1. Code → business token (the code lives 5 minutes, single use).
  let token: string
  try {
    token = await exchangeSignupCode(code, env)
  } catch (err) {
    return fail(502, 'exchange_failed', err instanceof Error ? err.message : 'Code exchange failed', metaCodeOf(err))
  }

  // 2. Which number. Coexistence only reports the WABA.
  let phones: WabaPhone[]
  try {
    phones = await listWabaPhones(wabaId, token, env)
  } catch (err) {
    return fail(502, 'no_phone', err instanceof Error ? err.message : 'Could not read the WABA numbers', metaCodeOf(err))
  }
  let phone: WabaPhone | undefined
  if (requestedPhone) phone = phones.find((p) => p.id === requestedPhone)
  else if (phones.length === 1) phone = phones[0]
  else if (input.coexistence) {
    const onApp = phones.filter((p) => p.isOnBizApp)
    if (onApp.length === 1) phone = onApp[0]
  }
  if (!phone) {
    return phones.length > 1 && !requestedPhone
      ? fail(409, 'choose_phone', 'The WhatsApp account has several numbers; finish the signup choosing one.')
      : fail(404, 'no_phone', 'The number is not part of that WhatsApp Business account.')
  }

  // 3. Multi-tenant guards: one account per number, one number per account.
  const { data: claimed, error: claimedErr } = await db
    .from('whatsapp_config')
    .select('account_id')
    .eq('phone_number_id', phone.id)
    .neq('account_id', input.accountId)
    .limit(1)
  if (claimedErr) return fail(500, 'save_failed', 'Could not check the number.')
  if (claimed && claimed.length > 0) {
    return fail(409, 'phone_taken', 'This number is already connected to another account.')
  }
  const { data: existingRows, error: existingErr } = await db
    .from('whatsapp_config')
    .select('id, phone_number_id, status')
    .eq('account_id', input.accountId)
    .limit(1)
  if (existingErr) return fail(500, 'save_failed', 'Could not read the current connection.')
  const existing = existingRows?.[0] as { id: string; phone_number_id: string; status: string } | undefined
  if (existing && existing.phone_number_id !== phone.id && existing.status === 'connected') {
    return fail(
      409,
      'other_number_connected',
      'This account already has another WhatsApp number connected. Disconnect it first.',
    )
  }

  // 4. Webhooks of this WABA go to the platform app.
  try {
    await subscribeAppToWaba(wabaId, token, env)
  } catch (err) {
    return fail(502, 'subscribe_failed', err instanceof Error ? err.message : 'Subscribing the app failed', metaCodeOf(err))
  }

  // 5. Register only a new number. A Coexistence number is already live
  //    on the WhatsApp Business app; /register would take it off.
  let registrationError: string | null = null
  let registrationCode: number | null = null
  if (!input.coexistence && pin) {
    try {
      await registerNumber(phone.id, token, pin, env)
    } catch (err) {
      registrationError = err instanceof Error ? err.message : 'Registration failed'
      registrationCode = metaCodeOf(err)
    }
  }

  // 6. Store (encrypted). Extended columns need migration 087.
  const now = new Date().toISOString()
  const base: Record<string, unknown> = {
    phone_number_id: phone.id,
    waba_id: wabaId,
    access_token: encrypt(token),
    status: registrationError ? 'disconnected' : 'connected',
    connected_at: registrationError ? null : now,
    registered_at: registrationError ? null : now,
    subscribed_apps_at: now,
    last_registration_error: registrationError,
    updated_at: now,
  }
  const extended: Record<string, unknown> = {
    connection_mode: 'embedded',
    business_id: input.businessId?.trim() || null,
    is_coexistence: input.coexistence,
    onboarded_at: now,
    contacts_sync_requested_at: null,
    history_sync_requested_at: null,
    history_sync_status: null,
    account_event: null,
    account_event_at: null,
  }
  const save = async (row: Record<string, unknown>) =>
    existing
      ? db.from('whatsapp_config').update(row).eq('id', existing.id).eq('account_id', input.accountId).select('id')
      : db
          .from('whatsapp_config')
          .insert({ account_id: input.accountId, user_id: input.userId, verify_token: null, ...row })
          .select('id')
  let { data: saved, error: saveErr } = await save({ ...base, ...extended })
  if (isMissingColumn(saveErr)) ({ data: saved, error: saveErr } = await save(base))
  if (saveErr || !saved || saved.length === 0) {
    if (saveErr?.code === '23505') return fail(409, 'phone_taken', 'This number is already connected to another account.')
    console.error('[whatsapp/es] saving the connection failed:', saveErr?.code ?? 'no rows')
    return fail(500, 'save_failed', 'Could not save the connection.')
  }

  if (registrationError) return fail(502, 'register_failed', registrationError, registrationCode)

  return {
    ok: true,
    phoneNumberId: phone.id,
    wabaId,
    displayPhoneNumber: phone.displayPhoneNumber,
    verifiedName: phone.verifiedName,
    coexistence: input.coexistence,
    token,
  }
}

/**
 * Coexistence: ask Meta for the WhatsApp Business app's contacts, then its
 * history. Each is allowed once; the request timestamps make a repeat a
 * no-op. Best-effort — never throws.
 */
export async function requestCoexistenceSyncs(
  db: SupabaseClient,
  args: { accountId: string; phoneNumberId: string; token: string },
  env: Env = process.env,
): Promise<{ contacts: boolean; history: boolean }> {
  const result = { contacts: false, history: false }
  const { data, error } = await db
    .from('whatsapp_config')
    .select('id, contacts_sync_requested_at, history_sync_requested_at')
    .eq('account_id', args.accountId)
    .eq('phone_number_id', args.phoneNumberId)
    .limit(1)
  if (error && !isMissingColumn(error)) return result
  const row = data?.[0] as
    | { id: string; contacts_sync_requested_at?: string | null; history_sync_requested_at?: string | null }
    | undefined
  const steps: Array<[CoexistenceSyncType, 'contacts' | 'history', string]> = [
    ['smb_app_state_sync', 'contacts', 'contacts_sync_requested_at'],
    ['history', 'history', 'history_sync_requested_at'],
  ]
  for (const [syncType, key, column] of steps) {
    if (row && (row as Record<string, unknown>)[column]) continue
    try {
      await requestSmbAppData(args.phoneNumberId, args.token, syncType, env)
      result[key] = true
      if (row) {
        const patch: Record<string, unknown> = { [column]: new Date().toISOString() }
        if (key === 'history') patch.history_sync_status = 'importing'
        await db.from('whatsapp_config').update(patch).eq('id', row.id)
      }
    } catch (err) {
      console.error(`[whatsapp/es] ${syncType} request failed:`, err instanceof Error ? err.message : err)
    }
  }
  return result
}
