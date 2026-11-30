import { NextResponse } from 'next/server'

import { getCurrentAccount, requireRole, toErrorResponse, UnauthorizedError, ForbiddenError } from '@/lib/auth/account'
import { accountModuleEnabled } from '@/lib/modules-server'
import { deleteTelegramWebhook } from '@/lib/telegram/send'
import {
  encryptTelegramBotToken,
  isEncryptedTelegramToken,
  isValidTelegramBotToken,
  readTelegramBotToken,
  telegramEncryptionReady,
  telegramTokenHint,
} from '@/lib/telegram/secrets'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

// ============================================================
// GET/PUT/DELETE /api/telegram/settings
//
// The bot token never reaches the browser. It is stored encrypted
// (src/lib/telegram/secrets.ts) and the settings card only learns
// whether one is saved plus its last 4 characters.
//
// - GET (any member): { configured, hint, telegram_chat_id,
//   telegram_notify_enabled, telegram_admin_chat_enabled }.
// - PUT { bot_token } (admin, `telegram` module): saves it encrypted.
//   The same token again keeps the chat; a different bot can't message
//   the old chat, so the chat, the alerts and the owner assistant are
//   reset (its webhook on the old bot is removed, best-effort).
// - DELETE (admin): removes the token and everything that depended on it.
//
// The notification switch, the detected chat id and the weekly summary
// switch stay direct column writes from the card (RLS, owner/admin).
// ============================================================

interface TelegramSettingsRow {
  telegram_bot_token: string | null
  telegram_chat_id: string | null
  telegram_notify_enabled: boolean | null
  telegram_admin_chat_enabled: boolean | null
}

const SELECT = 'telegram_bot_token, telegram_chat_id, telegram_notify_enabled, telegram_admin_chat_enabled'

/** Everything that belonged to the previous bot. */
const RESET_BOT = {
  telegram_chat_id: null,
  telegram_notify_enabled: false,
  telegram_admin_chat_enabled: false,
  telegram_webhook_secret: null,
}

function view(row: TelegramSettingsRow) {
  return {
    configured: !!readTelegramBotToken(row.telegram_bot_token),
    hint: telegramTokenHint(row.telegram_bot_token),
    telegram_chat_id: row.telegram_chat_id ?? null,
    telegram_notify_enabled: !!row.telegram_notify_enabled,
    telegram_admin_chat_enabled: !!row.telegram_admin_chat_enabled,
  }
}

function failure(err: unknown, label: string): NextResponse {
  if (err instanceof UnauthorizedError || err instanceof ForbiddenError) return toErrorResponse(err)
  console.error(`[telegram settings] ${label} failed:`, err)
  return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
}

/** Unregister the old bot's webhook so it stops calling us. Never throws. */
async function dropOldWebhook(row: TelegramSettingsRow): Promise<void> {
  const old = readTelegramBotToken(row.telegram_bot_token)
  if (!old || !row.telegram_admin_chat_enabled) return
  try {
    await deleteTelegramWebhook(old)
  } catch (err) {
    console.error('[telegram settings] old webhook removal failed (continuing):', err)
  }
}

export async function GET(): Promise<NextResponse> {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    const { data, error } = await supabase.from('accounts').select(SELECT).eq('id', accountId).single()
    if (error || !data) throw error ?? new Error('account not found')
    return NextResponse.json(view(data as TelegramSettingsRow))
  } catch (err) {
    return failure(err, 'load')
  }
}

export async function PUT(request: Request): Promise<NextResponse> {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    if (!(await accountModuleEnabled(supabase, accountId, 'telegram'))) {
      return NextResponse.json({ error: 'Module disabled' }, { status: 403 })
    }
    const limit = checkRateLimit(`telegram-settings:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = (await request.json().catch(() => null)) as { bot_token?: unknown } | null
    const token = typeof body?.bot_token === 'string' ? body.bot_token.trim() : ''
    if (!isValidTelegramBotToken(token)) {
      return NextResponse.json({ error: 'invalid_token' }, { status: 400 })
    }
    if (!telegramEncryptionReady()) {
      console.error('[telegram settings] ENCRYPTION_KEY is missing or invalid; refusing to store the token')
      return NextResponse.json({ error: 'encryption_unavailable' }, { status: 500 })
    }

    const { data: current, error: loadErr } = await supabase.from('accounts').select(SELECT).eq('id', accountId).single()
    if (loadErr || !current) throw loadErr ?? new Error('account not found')
    const row = current as TelegramSettingsRow
    const same = readTelegramBotToken(row.telegram_bot_token) === token

    if (same && isEncryptedTelegramToken(row.telegram_bot_token)) {
      return NextResponse.json({ ...view(row), unchanged: true })
    }
    if (!same) await dropOldWebhook(row)

    const { data, error } = await supabase
      .from('accounts')
      .update({ telegram_bot_token: encryptTelegramBotToken(token), ...(same ? {} : RESET_BOT) })
      .eq('id', accountId)
      .select(SELECT)
    if (error) throw error
    if (!data?.length) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    return NextResponse.json({ ...view(data[0] as TelegramSettingsRow), unchanged: same })
  } catch (err) {
    return failure(err, 'save')
  }
}

export async function DELETE(): Promise<NextResponse> {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    if (!(await accountModuleEnabled(supabase, accountId, 'telegram'))) {
      return NextResponse.json({ error: 'Module disabled' }, { status: 403 })
    }
    const limit = checkRateLimit(`telegram-settings:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const { data: current, error: loadErr } = await supabase.from('accounts').select(SELECT).eq('id', accountId).single()
    if (loadErr || !current) throw loadErr ?? new Error('account not found')
    await dropOldWebhook(current as TelegramSettingsRow)

    const { data, error } = await supabase
      .from('accounts')
      .update({ telegram_bot_token: null, ...RESET_BOT })
      .eq('id', accountId)
      .select(SELECT)
    if (error) throw error
    if (!data?.length) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    return NextResponse.json(view(data[0] as TelegramSettingsRow))
  } catch (err) {
    return failure(err, 'remove')
  }
}
