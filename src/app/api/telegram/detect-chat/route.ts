import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse, UnauthorizedError, ForbiddenError } from '@/lib/auth/account'
import { accountModuleEnabled } from '@/lib/modules-server'
import { getLatestTelegramChat } from '@/lib/telegram/send'
import { readTelegramBotToken } from '@/lib/telegram/secrets'

// Proxies Telegram's getUpdates lookup for the Channels settings UI's
// "Detect chat" button — Telegram's API doesn't send permissive CORS
// headers, so this can't be called directly from the browser. Reads
// the bot token the admin already saved on `accounts` (through
// /api/telegram/settings, encrypted at rest) rather than accepting one in the request body, so a caller can't
// use this account's session to probe an arbitrary bot token.
export async function POST(): Promise<NextResponse> {
  try {
    const { supabase, accountId } = await requireRole('admin')
    if (!(await accountModuleEnabled(supabase, accountId, 'telegram'))) {
      return NextResponse.json({ error: 'Module disabled' }, { status: 403 })
    }

    const { data: account, error } = await supabase
      .from('accounts')
      .select('telegram_bot_token')
      .eq('id', accountId)
      .single()

    const botToken = readTelegramBotToken(account?.telegram_bot_token)
    if (error || !botToken) {
      return NextResponse.json({ error: 'Primero guarda el token del bot.' }, { status: 400 })
    }

    let chat: Awaited<ReturnType<typeof getLatestTelegramChat>>
    try {
      chat = await getLatestTelegramChat(botToken)
    } catch (err) {
      // getUpdates is refused while a webhook is set (the Telegram
      // assistant registers one).
      if (err instanceof Error && /webhook is active/i.test(err.message)) {
        return NextResponse.json(
          { error: 'Apaga el asistente de Telegram, detecta el chat y vuelve a encenderlo.' },
          { status: 409 },
        )
      }
      throw err
    }
    if (!chat) {
      return NextResponse.json(
        { error: 'El bot no ha recibido mensajes. Abre tu bot en Telegram, envíale cualquier mensaje (por ejemplo "hola") y vuelve a intentarlo.' },
        { status: 404 },
      )
    }

    return NextResponse.json({ chat_id: chat.chatId, name: chat.name })
  } catch (err) {
    if (err instanceof UnauthorizedError || err instanceof ForbiddenError) {
      return toErrorResponse(err)
    }
    console.error('[telegram detect-chat] failed:', err)
    const message = err instanceof Error ? err.message : 'Internal server error'
    return NextResponse.json({ error: message }, { status: 502 })
  }
}
