import crypto from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'

import { decrypt, encrypt } from '@/lib/whatsapp/encryption'

// ============================================================
// Telegram secrets at rest (server only).
//
// `accounts.telegram_bot_token` and `accounts.telegram_webhook_secret`
// (migrations 050/051) sit on the accounts row, which every member of
// the account can SELECT through RLS. So neither is stored usable:
//
// - The bot token is AES-256-GCM encrypted with the same ENCRYPTION_KEY
//   as the WhatsApp/Instagram tokens, prefixed `enc:v1:` (a bot token
//   itself contains a colon, so the format is told apart by the prefix,
//   never by counting colons). `readTelegramBotToken` decrypts it and
//   returns an old plaintext value as-is, so rows saved before this
//   change keep working until `backfillTelegramSecrets` upgrades them.
// - The webhook secret is only needed in plaintext once, when it is
//   handed to Telegram's setWebhook; the row keeps `sha256:<hex>` and
//   `telegramWebhookSecretMatches` compares the header timing-safely
//   against the hash, or against an old plaintext value.
// ============================================================

export const TELEGRAM_TOKEN_PREFIX = 'enc:v1:'
export const TELEGRAM_SECRET_HASH_PREFIX = 'sha256:'

/** Loose shape check for a BotFather token: `<bot id>:<secret>`. */
const BOT_TOKEN_RE = /^\d{3,20}:[A-Za-z0-9_-]{20,80}$/

export function isValidTelegramBotToken(value: string): boolean {
  return BOT_TOKEN_RE.test(value)
}

export function isEncryptedTelegramToken(stored: string | null | undefined): boolean {
  return typeof stored === 'string' && stored.startsWith(TELEGRAM_TOKEN_PREFIX)
}

export function encryptTelegramBotToken(token: string): string {
  return `${TELEGRAM_TOKEN_PREFIX}${encrypt(token)}`
}

/**
 * The usable bot token from a stored value (or a row carrying
 * `telegram_bot_token`). Encrypted → decrypted; legacy plaintext →
 * as-is; empty or undecryptable → null (logged, never thrown, so a bad
 * row only silences that account's alerts).
 */
export function readTelegramBotToken(
  source: string | null | undefined | { telegram_bot_token?: string | null },
): string | null {
  const stored = typeof source === 'object' && source !== null ? source.telegram_bot_token : source
  if (typeof stored !== 'string') return null
  const value = stored.trim()
  if (!value) return null
  if (!isEncryptedTelegramToken(value)) return value
  try {
    const plain = decrypt(value.slice(TELEGRAM_TOKEN_PREFIX.length)).trim()
    return plain || null
  } catch (err) {
    console.error('[telegram] bot token could not be decrypted (check ENCRYPTION_KEY):', err instanceof Error ? err.message : err)
    return null
  }
}

/** Last 4 characters of the token, for a masked "configured" hint. */
export function telegramTokenHint(stored: string | null | undefined): string | null {
  const token = readTelegramBotToken(stored)
  return token && token.length > 8 ? token.slice(-4) : null
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex')
}

export function isHashedTelegramSecret(stored: string | null | undefined): boolean {
  return typeof stored === 'string' && stored.startsWith(TELEGRAM_SECRET_HASH_PREFIX)
}

export function hashTelegramWebhookSecret(secret: string): string {
  return `${TELEGRAM_SECRET_HASH_PREFIX}${sha256Hex(secret)}`
}

/** A fresh secret for setWebhook (Telegram allows A-Z a-z 0-9 _ -, ≤256). */
export function newTelegramWebhookSecret(): string {
  return crypto.randomBytes(32).toString('hex')
}

/**
 * Does the `X-Telegram-Bot-Api-Secret-Token` header match what the row
 * stores? Works with the hashed form and with a legacy plaintext secret.
 * Both sides are reduced to a sha256 digest first, so the comparison is
 * constant-time and the lengths always match.
 */
export function telegramWebhookSecretMatches(stored: string | null | undefined, header: string | null | undefined): boolean {
  if (typeof stored !== 'string' || !stored || typeof header !== 'string' || !header) return false
  const expectedHex = isHashedTelegramSecret(stored) ? stored.slice(TELEGRAM_SECRET_HASH_PREFIX.length).toLowerCase() : sha256Hex(stored)
  const expected = Buffer.from(expectedHex, 'hex')
  const actual = Buffer.from(sha256Hex(header), 'hex')
  if (expected.length !== 32 || expected.length !== actual.length) return false
  return crypto.timingSafeEqual(expected, actual)
}

/** The encryption key works (round trip): never write ciphertext that
 *  could not be read back. */
export function telegramEncryptionReady(): boolean {
  try {
    const probe = 'probe-123456:telegram'
    return readTelegramBotToken(encryptTelegramBotToken(probe)) === probe
  } catch {
    return false
  }
}

interface SecretRow {
  id: string
  telegram_bot_token: string | null
  telegram_webhook_secret: string | null
}

/**
 * One-off, idempotent upgrade of old rows: encrypts plaintext bot tokens
 * and hashes plaintext webhook secrets (service role). Each update is
 * conditional on the value it read, so a save racing with it wins.
 * Rows already upgraded, or with nulls, are left alone. Returns how many
 * rows changed.
 */
export async function backfillTelegramSecrets(db: SupabaseClient): Promise<number> {
  if (!telegramEncryptionReady()) {
    console.error('[telegram] secrets backfill skipped: ENCRYPTION_KEY is missing or invalid')
    return 0
  }
  const PAGE = 500
  let changed = 0
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db
      .from('accounts')
      .select('id, telegram_bot_token, telegram_webhook_secret')
      .or('telegram_bot_token.not.is.null,telegram_webhook_secret.not.is.null')
      .order('id', { ascending: true })
      .range(from, from + PAGE - 1)
    if (error) {
      // Columns missing (050/051 not applied) = nothing to do.
      if (error.code === '42703') return changed
      throw error
    }
    const rows = (data ?? []) as SecretRow[]
    for (const row of rows) {
      const token = row.telegram_bot_token
      if (typeof token === 'string' && token.trim() && !isEncryptedTelegramToken(token)) {
        const { data: done, error: upErr } = await db
          .from('accounts')
          .update({ telegram_bot_token: encryptTelegramBotToken(token.trim()) })
          .eq('id', row.id)
          .eq('telegram_bot_token', token)
          .select('id')
        if (upErr) console.error('[telegram] token backfill failed for', row.id, upErr.message)
        else if (done?.length) changed += 1
      }
      const secret = row.telegram_webhook_secret
      if (typeof secret === 'string' && secret && !isHashedTelegramSecret(secret)) {
        const { data: done, error: upErr } = await db
          .from('accounts')
          .update({ telegram_webhook_secret: hashTelegramWebhookSecret(secret) })
          .eq('id', row.id)
          .eq('telegram_webhook_secret', secret)
          .select('id')
        if (upErr) console.error('[telegram] secret backfill failed for', row.id, upErr.message)
        else if (done?.length) changed += 1
      }
    }
    if (rows.length < PAGE) return changed
  }
}
