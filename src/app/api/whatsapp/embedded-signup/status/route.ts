import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { accountModuleEnabled } from '@/lib/modules-server'
import { appBaseUrl } from '@/lib/google-calendar/oauth'
import { embeddedSignupClientConfig } from '@/lib/whatsapp/embedded-signup'
import { isDirectNumber } from '@/lib/whatsapp/app-config'

const FULL =
  'phone_number_id, waba_id, status, connected_at, last_registration_error, connection_mode, is_coexistence, onboarded_at, contacts_sync_requested_at, history_sync_requested_at, history_sync_status, account_event, account_event_at'
const BASIC = 'phone_number_id, waba_id, status, connected_at, last_registration_error'

// GET /api/whatsapp/embedded-signup/status — what Canales → WhatsApp needs
// to open Embedded Signup (app id + config id, no secret) and the
// account's current connection. Never returns a token.
export async function GET() {
  try {
    const { supabase, accountId } = await getCurrentAccount()
    if (!(await accountModuleEnabled(supabase, accountId, 'whatsapp_embedded_signup'))) {
      return NextResponse.json({ error: 'module_disabled' }, { status: 403 })
    }
    const db = supabaseAdmin()
    let migrationPending = false
    const load = (cols: string) =>
      db.from('whatsapp_config').select(cols).eq('account_id', accountId).limit(1) as unknown as Promise<{
        data: Record<string, unknown>[] | null
        error: { code?: string } | null
      }>
    let { data, error } = await load(FULL)
    if (error?.code === '42703') {
      migrationPending = true
      ;({ data, error } = await load(BASIC))
    }
    if (error) console.error('[whatsapp/es] status lookup failed:', error.code)
    const row = data?.[0] ?? null
    const client = embeddedSignupClientConfig()
    return NextResponse.json({
      ...client,
      migrationPending,
      webhookUrl: `${appBaseUrl()}/api/whatsapp/webhook`,
      connection: row
        ? {
            phoneNumberId: row.phone_number_id ?? null,
            wabaId: row.waba_id ?? null,
            status: row.status ?? 'disconnected',
            connectedAt: row.connected_at ?? null,
            registrationError: row.last_registration_error ?? null,
            mode: isDirectNumber(String(row.phone_number_id ?? ''))
              ? 'direct'
              : ((row.connection_mode as string | undefined) ?? 'manual'),
            coexistence: row.is_coexistence === true,
            onboardedAt: row.onboarded_at ?? null,
            contactsSyncRequestedAt: row.contacts_sync_requested_at ?? null,
            historySyncRequestedAt: row.history_sync_requested_at ?? null,
            historySyncStatus: row.history_sync_status ?? null,
            accountEvent: row.account_event ?? null,
            accountEventAt: row.account_event_at ?? null,
          }
        : null,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
