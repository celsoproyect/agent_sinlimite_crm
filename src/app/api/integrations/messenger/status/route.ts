import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { accountModuleEnabled } from '@/lib/modules-server'
import { appBaseUrl } from '@/lib/google-calendar/oauth'
import { messengerConfigured, messengerRedirectUri, MESSENGER_PERMISSIONS } from '@/lib/messenger/api'
import { isMissingTable } from '@/lib/messenger/connection'

// Connection state for Canales → Facebook Messenger. Never returns the token.
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    if (!(await accountModuleEnabled(supabase, accountId, 'messenger'))) {
      return NextResponse.json({ error: 'Module disabled' }, { status: 403 })
    }
    const { data, error } = await supabaseAdmin()
      .from('messenger_connections')
      .select('page_id, page_name, page_picture_url, ai_enabled, created_at')
      .eq('account_id', accountId)
      .maybeSingle()
    const migrationPending = isMissingTable(error)
    if (error && !migrationPending) console.error('[messenger] status lookup failed:', error.code)
    return NextResponse.json({
      configured: messengerConfigured(),
      migrationPending,
      connected: !!data,
      pageId: data?.page_id ?? null,
      pageName: data?.page_name ?? null,
      pagePictureUrl: data?.page_picture_url ?? null,
      aiEnabled: data?.ai_enabled ?? true,
      connectedAt: data?.created_at ?? null,
      permissions: MESSENGER_PERMISSIONS,
      redirectUri: messengerRedirectUri(),
      webhookUrl: `${appBaseUrl()}/api/messenger/webhook`,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
