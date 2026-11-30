import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse, UnauthorizedError, ForbiddenError } from '@/lib/auth/account'
import { accountModuleEnabled } from '@/lib/modules-server'
import { sendTelegramMessage } from '@/lib/telegram/send'
import { readTelegramBotToken } from '@/lib/telegram/secrets'

// "Send test message" button on the Channels settings UI — confirms
// the saved bot token + chat id actually work before the admin turns
// on lead notifications for real.
export async function POST(): Promise<NextResponse> {
  try {
    const { supabase, accountId } = await requireRole('admin')
    if (!(await accountModuleEnabled(supabase, accountId, 'telegram'))) {
      return NextResponse.json({ error: 'Module disabled' }, { status: 403 })
    }

    const { data: account, error } = await supabase
      .from('accounts')
      .select('telegram_bot_token, telegram_chat_id')
      .eq('id', accountId)
      .single()

    const botToken = readTelegramBotToken(account?.telegram_bot_token)
    if (error || !botToken || !account?.telegram_chat_id) {
      return NextResponse.json({ error: 'Primero guarda el token y detecta el chat.' }, { status: 400 })
    }

    await sendTelegramMessage({
      botToken,
      chatId: account.telegram_chat_id,
      text: '✅ CRM: este chat recibirá tus notificaciones de nuevos leads.',
    })

    return NextResponse.json({ ok: true })
  } catch (err) {
    if (err instanceof UnauthorizedError || err instanceof ForbiddenError) {
      return toErrorResponse(err)
    }
    console.error('[telegram test] failed:', err)
    const message = err instanceof Error ? err.message : 'Internal server error'
    return NextResponse.json({ error: message }, { status: 502 })
  }
}
