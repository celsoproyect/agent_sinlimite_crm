import { NextResponse } from 'next/server'
import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { accountModuleEnabled } from '@/lib/modules-server'
import { appBaseUrl } from '@/lib/google-calendar/oauth'
import { embeddedSignupClientConfig } from '@/lib/whatsapp/embedded-signup'
import { isDirectNumber, whatsappAccessToken } from '@/lib/whatsapp/app-config'
import { verifyPhoneNumber } from '@/lib/whatsapp/meta-api'

const FULL =
  'phone_number_id, waba_id, access_token, status, connected_at, last_registration_error, connection_mode, is_coexistence, onboarded_at, contacts_sync_requested_at, history_sync_requested_at, history_sync_status, account_event, account_event_at'
const BASIC = 'phone_number_id, waba_id, access_token, status, connected_at, last_registration_error'
const DETAILS_TIMEOUT_MS = 4000

/**
 * The connected number as Meta shows it (+1 829-805-9191) and its display
 * name. Not stored, so it's read from Meta; best-effort with a short
 * timeout (null on any failure, the page still works).
 */
async function phoneDetails(
  row: Record<string, unknown>,
): Promise<{ displayPhoneNumber: string | null; verifiedName: string | null }> {
  const none = { displayPhoneNumber: null, verifiedName: null }
  const phoneNumberId = typeof row.phone_number_id === 'string' ? row.phone_number_id : ''
  if (!phoneNumberId || row.status !== 'connected') return none
  try {
    const accessToken = whatsappAccessToken(row as { access_token?: string | null; phone_number_id?: string | null })
    if (!accessToken) return none
    const info = await Promise.race([
      verifyPhoneNumber({ phoneNumberId, accessToken }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), DETAILS_TIMEOUT_MS)),
    ])
    return {
      displayPhoneNumber: info?.display_phone_number ?? null,
      verifiedName: info?.verified_name ?? null,
    }
  } catch {
    return none
  }
}

// GET /api/whatsapp/embedded-signup/status — what Canales → WhatsApp needs
// to open Embedded Signup (app id + config id, no secret) and the
// account's current connection (with the number and display name read
// from Meta) and whether Coexistence is enabled. Never returns a token.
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
    const details = row ? await phoneDetails(row) : null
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
            displayPhoneNumber: details?.displayPhoneNumber ?? null,
            verifiedName: details?.verifiedName ?? null,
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
