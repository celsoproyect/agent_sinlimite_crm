import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

import {
  backfillTelegramSecrets,
  encryptTelegramBotToken,
  hashTelegramWebhookSecret,
  isEncryptedTelegramToken,
  isValidTelegramBotToken,
  newTelegramWebhookSecret,
  readTelegramBotToken,
  telegramEncryptionReady,
  telegramTokenHint,
  telegramWebhookSecretMatches,
} from './secrets'

const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw'

describe('bot token at rest', () => {
  it('encrypts with the enc:v1: prefix and reads it back', () => {
    const stored = encryptTelegramBotToken(TOKEN)
    expect(stored.startsWith('enc:v1:')).toBe(true)
    expect(stored).not.toContain(TOKEN)
    expect(isEncryptedTelegramToken(stored)).toBe(true)
    expect(readTelegramBotToken(stored)).toBe(TOKEN)
    expect(readTelegramBotToken({ telegram_bot_token: stored })).toBe(TOKEN)
  })

  it('passes an old plaintext token through unchanged', () => {
    expect(readTelegramBotToken(TOKEN)).toBe(TOKEN)
    expect(readTelegramBotToken({ telegram_bot_token: ` ${TOKEN} ` })).toBe(TOKEN)
  })

  it('returns null for empty or undecryptable values, never throws', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(readTelegramBotToken(null)).toBeNull()
    expect(readTelegramBotToken('  ')).toBeNull()
    expect(readTelegramBotToken('enc:v1:garbage')).toBeNull()
    err.mockRestore()
  })

  it('validates the BotFather shape and masks all but the last 4', () => {
    expect(isValidTelegramBotToken(TOKEN)).toBe(true)
    expect(isValidTelegramBotToken('hola')).toBe(false)
    expect(isValidTelegramBotToken(`${TOKEN}\nx`)).toBe(false)
    expect(telegramTokenHint(encryptTelegramBotToken(TOKEN))).toBe('Dsaw')
    expect(telegramTokenHint(TOKEN)).toBe('Dsaw')
    expect(telegramTokenHint(null)).toBeNull()
    expect(telegramEncryptionReady()).toBe(true)
  })
})

describe('webhook secret', () => {
  it('stores only a sha256 hash and matches the header against it', () => {
    const secret = newTelegramWebhookSecret()
    const stored = hashTelegramWebhookSecret(secret)
    expect(stored).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(stored).not.toContain(secret)
    expect(telegramWebhookSecretMatches(stored, secret)).toBe(true)
    expect(telegramWebhookSecretMatches(stored, `${secret}x`)).toBe(false)
    expect(telegramWebhookSecretMatches(stored, stored)).toBe(false)
  })

  it('still accepts a legacy plaintext secret', () => {
    expect(telegramWebhookSecretMatches('legacy-secret', 'legacy-secret')).toBe(true)
    expect(telegramWebhookSecretMatches('legacy-secret', 'legacy-secreT')).toBe(false)
  })

  it('rejects missing values', () => {
    expect(telegramWebhookSecretMatches(null, 'x')).toBe(false)
    expect(telegramWebhookSecretMatches('x', null)).toBe(false)
    expect(telegramWebhookSecretMatches('sha256:zz', 'x')).toBe(false)
  })
})

/** accounts table stand-in that honours the conditional `.eq()` updates. */
function fakeAccounts(rows: Record<string, string | null>[]) {
  const db = {
    from: () => {
      let patch: Record<string, unknown> | null = null
      const filters: [string, unknown][] = []
      const q: Record<string, unknown> = {}
      for (const m of ['or', 'order']) q[m] = () => q
      q.select = () => q
      q.update = (p: Record<string, unknown>) => ((patch = p), q)
      q.eq = (col: string, v: unknown) => (filters.push([col, v]), q)
      q.range = (from: number, to: number) => Promise.resolve({ data: rows.slice(from, to + 1).map((r) => ({ ...r })), error: null })
      q.then = (ok: (v: unknown) => unknown) => {
        const hit = rows.filter((r) => filters.every(([c, v]) => r[c] === v))
        for (const r of hit) Object.assign(r, patch)
        return Promise.resolve({ data: hit.map((r) => ({ id: r.id })), error: null }).then(ok)
      }
      return q
    },
  }
  return db as unknown as SupabaseClient
}

describe('backfillTelegramSecrets', () => {
  it('upgrades plaintext rows once and leaves upgraded or empty rows alone', async () => {
    const rows = [
      { id: 'a', telegram_bot_token: TOKEN, telegram_webhook_secret: 'plain-secret' },
      { id: 'b', telegram_bot_token: encryptTelegramBotToken(TOKEN), telegram_webhook_secret: hashTelegramWebhookSecret('s') },
      { id: 'c', telegram_bot_token: null, telegram_webhook_secret: null },
    ]
    const before = { ...rows[1] }
    const db = fakeAccounts(rows)
    expect(await backfillTelegramSecrets(db)).toBe(2)
    expect(isEncryptedTelegramToken(rows[0].telegram_bot_token)).toBe(true)
    expect(readTelegramBotToken(rows[0].telegram_bot_token)).toBe(TOKEN)
    expect(telegramWebhookSecretMatches(rows[0].telegram_webhook_secret, 'plain-secret')).toBe(true)
    expect(rows[1]).toEqual(before)
    expect(rows[2]).toEqual({ id: 'c', telegram_bot_token: null, telegram_webhook_secret: null })

    expect(await backfillTelegramSecrets(db)).toBe(0)
  })
})
