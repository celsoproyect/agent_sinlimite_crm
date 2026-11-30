import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ForbiddenError } from '@/lib/auth/account'
import { __resetRateLimitForTests } from '@/lib/rate-limit'
import { encryptTelegramBotToken, isEncryptedTelegramToken, readTelegramBotToken } from '@/lib/telegram/secrets'

const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw'
const OTHER = '987654321:BBHdqTcvCH1vGWJxfSeofSAs0K5PALzz99'

let row: Record<string, unknown>
const updates: Record<string, unknown>[] = []

function fakeSupabase() {
  return {
    from: () => {
      let patch: Record<string, unknown> | null = null
      const q: Record<string, unknown> = {}
      q.select = () => q
      q.eq = () => q
      q.update = (p: Record<string, unknown>) => ((patch = p), q)
      q.single = () => Promise.resolve({ data: { ...row }, error: null })
      q.then = (ok: (v: unknown) => unknown) => {
        if (patch) {
          updates.push(patch)
          Object.assign(row, patch)
        }
        return Promise.resolve({ data: [{ ...row }], error: null }).then(ok)
      }
      return q
    },
  }
}

const h = vi.hoisted(() => ({
  requireRole: vi.fn(),
  getCurrentAccount: vi.fn(),
  moduleOn: vi.fn(async () => true),
  deleteTelegramWebhook: vi.fn(async () => undefined),
}))
vi.mock('@/lib/auth/account', async () => ({
  ...(await vi.importActual<typeof import('@/lib/auth/account')>('@/lib/auth/account')),
  requireRole: h.requireRole,
  getCurrentAccount: h.getCurrentAccount,
}))
vi.mock('@/lib/modules-server', () => ({ accountModuleEnabled: h.moduleOn }))
vi.mock('@/lib/telegram/send', () => ({ deleteTelegramWebhook: h.deleteTelegramWebhook }))

import { DELETE, GET, PUT } from './route'

const put = (body: unknown) => PUT(new Request('http://x/api/telegram/settings', { method: 'PUT', body: JSON.stringify(body) }))

beforeEach(() => {
  __resetRateLimitForTests()
  vi.clearAllMocks()
  updates.length = 0
  row = {
    telegram_bot_token: TOKEN,
    telegram_chat_id: 'chat-1',
    telegram_notify_enabled: true,
    telegram_admin_chat_enabled: true,
  }
  const ctx = async () => ({ supabase: fakeSupabase(), accountId: 'acct-1', userId: 'user-1' })
  h.requireRole.mockImplementation(ctx)
  h.getCurrentAccount.mockImplementation(ctx)
  h.moduleOn.mockResolvedValue(true)
})

describe('/api/telegram/settings', () => {
  it('GET never returns the token, only whether it is set and its last 4', async () => {
    row.telegram_bot_token = encryptTelegramBotToken(TOKEN)
    const json = await (await GET()).json()
    expect(json).toEqual({
      configured: true,
      hint: 'Dsaw',
      telegram_chat_id: 'chat-1',
      telegram_notify_enabled: true,
      telegram_admin_chat_enabled: true,
    })
    expect(JSON.stringify(json)).not.toContain(TOKEN.slice(0, 20))
  })

  it('PUT with the same legacy token encrypts it and keeps the chat and alerts', async () => {
    const res = await put({ bot_token: TOKEN })
    expect(res.status).toBe(200)
    expect(updates).toHaveLength(1)
    expect(Object.keys(updates[0])).toEqual(['telegram_bot_token'])
    expect(isEncryptedTelegramToken(row.telegram_bot_token as string)).toBe(true)
    expect(readTelegramBotToken(row.telegram_bot_token as string)).toBe(TOKEN)
    expect(row.telegram_chat_id).toBe('chat-1')
    expect(h.deleteTelegramWebhook).not.toHaveBeenCalled()
  })

  it('PUT with a new token resets the old bot and removes its webhook', async () => {
    const json = await (await put({ bot_token: OTHER })).json()
    expect(h.deleteTelegramWebhook).toHaveBeenCalledWith(TOKEN)
    expect(readTelegramBotToken(row.telegram_bot_token as string)).toBe(OTHER)
    expect(row).toMatchObject({
      telegram_chat_id: null,
      telegram_notify_enabled: false,
      telegram_admin_chat_enabled: false,
      telegram_webhook_secret: null,
    })
    expect(json).toMatchObject({ configured: true, hint: 'zz99', unchanged: false })
  })

  it('PUT rejects a malformed token, a non-admin and a disabled module', async () => {
    expect((await put({ bot_token: 'hola' })).status).toBe(400)
    h.moduleOn.mockResolvedValueOnce(false)
    expect((await put({ bot_token: OTHER })).status).toBe(403)
    h.requireRole.mockRejectedValueOnce(new ForbiddenError())
    expect((await put({ bot_token: OTHER })).status).toBe(403)
    expect(updates).toEqual([])
  })

  it('DELETE clears the token and everything that depended on it', async () => {
    const json = await (await DELETE()).json()
    expect(h.deleteTelegramWebhook).toHaveBeenCalledWith(TOKEN)
    expect(row.telegram_bot_token).toBeNull()
    expect(json).toMatchObject({ configured: false, hint: null, telegram_chat_id: null, telegram_notify_enabled: false })
  })
})
