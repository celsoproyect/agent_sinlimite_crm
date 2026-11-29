// ============================================================
// Which Meta app WhatsApp runs on, and which token a number uses.
//
// The WhatsApp integration runs on the platform's Meta app
// (META_APP_ID / META_APP_SECRET, the same one Instagram and Messenger
// use). During the move from an older app, WHATSAPP_USE_LEGACY_APP
// (default true) keeps the old app's variables as a fallback:
//   - WHATSAPP_LEGACY_APP_SECRET: webhooks signed by the old app are
//     still accepted;
//   - WHATSAPP_LEGACY_APP_ID: used only when META_APP_ID is missing.
// Setting WHATSAPP_USE_LEGACY_APP=false drops both. With the legacy
// variables unset, the flag changes nothing.
//
// "Direct" mode: the platform's own number can run on a system-user
// token kept in the environment (WHATSAPP_DIRECT_SYSTEM_TOKEN) instead
// of the encrypted token in its whatsapp_config row. It applies only to
// the row whose phone_number_id is WHATSAPP_DIRECT_PHONE_NUMBER_ID, and
// nothing is re-registered: the number keeps its row, its account and
// its history. Unset = every number uses its stored token, as before.
// ============================================================

import { decrypt } from '@/lib/whatsapp/encryption'

type Env = Record<string, string | undefined>

function clean(v: string | undefined): string | undefined {
  const t = v?.trim()
  return t ? t : undefined
}

/** WHATSAPP_USE_LEGACY_APP: anything but false/0/off/no = true (the default). */
export function legacyWhatsAppAppEnabled(env: Env = process.env): boolean {
  const raw = clean(env.WHATSAPP_USE_LEGACY_APP)?.toLowerCase()
  if (!raw) return true
  return !['false', '0', 'off', 'no'].includes(raw)
}

/** The app id WhatsApp calls run under (template header uploads, Embedded Signup). */
export function whatsappAppId(env: Env = process.env): string | undefined {
  return clean(env.META_APP_ID) ?? (legacyWhatsAppAppEnabled(env) ? clean(env.WHATSAPP_LEGACY_APP_ID) : undefined)
}

/** The app secret used to exchange Embedded Signup codes (the platform's app only). */
export function whatsappAppSecret(env: Env = process.env): string | undefined {
  return clean(env.META_APP_SECRET)
}

/**
 * Secrets a WhatsApp webhook signature may be made with: the platform
 * app's, plus the old app's while the transition flag is on. Empty =
 * the webhook fails closed.
 */
export function whatsappWebhookSecrets(env: Env = process.env): string[] {
  const out: string[] = []
  const main = clean(env.META_APP_SECRET)
  if (main) out.push(main)
  const legacy = legacyWhatsAppAppEnabled(env) ? clean(env.WHATSAPP_LEGACY_APP_SECRET) : undefined
  if (legacy && legacy !== main) out.push(legacy)
  return out
}

/**
 * App-level verify token for the webhook's GET handshake. With Embedded
 * Signup the webhook is configured once on the app, not per number, so
 * no whatsapp_config row holds it.
 */
export function whatsappAppVerifyToken(env: Env = process.env): string | undefined {
  return clean(env.WHATSAPP_WEBHOOK_VERIFY_TOKEN) ?? clean(env.META_WEBHOOK_VERIFY_TOKEN)
}

export interface DirectConnection {
  token: string
  phoneNumberId: string
  wabaId: string | undefined
}

/** The direct (system user) connection, when its token and number are both set. */
export function directConnection(env: Env = process.env): DirectConnection | null {
  const token = clean(env.WHATSAPP_DIRECT_SYSTEM_TOKEN)
  const phoneNumberId = clean(env.WHATSAPP_DIRECT_PHONE_NUMBER_ID)
  if (!token || !phoneNumberId) return null
  return { token, phoneNumberId, wabaId: clean(env.WHATSAPP_DIRECT_WABA_ID) }
}

/** True when this number runs on the environment's system-user token. */
export function isDirectNumber(phoneNumberId: string | null | undefined, env: Env = process.env): boolean {
  const direct = directConnection(env)
  return !!direct && !!phoneNumberId && direct.phoneNumberId === phoneNumberId
}

/**
 * The access token for a whatsapp_config row: the direct system-user
 * token for the platform's own number when direct mode is set, else the
 * row's encrypted token. Every WhatsApp call goes through this.
 */
export function whatsappAccessToken(
  config: { access_token?: string | null; phone_number_id?: string | null },
  env: Env = process.env,
): string {
  const direct = directConnection(env)
  if (direct && config.phone_number_id && direct.phoneNumberId === config.phone_number_id) {
    return direct.token
  }
  return decrypt(config.access_token as string)
}
