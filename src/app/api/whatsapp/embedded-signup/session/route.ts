import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { accountModuleEnabled } from '@/lib/modules-server'
import { logSignupSession, type SessionLogEvent } from '@/lib/whatsapp/embedded-signup'

const BROWSER_EVENTS: ReadonlySet<SessionLogEvent> = new Set(['finish', 'finish_coexistence', 'cancel', 'error'])

const s = (v: unknown, n: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null)

// POST /api/whatsapp/embedded-signup/session — the browser reports the
// WA_EMBEDDED_SIGNUP event Meta posted (already parsed client side with
// parseSignupMessage). Logged for support; never fails the flow.
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    if (!(await accountModuleEnabled(supabase, accountId, 'whatsapp_embedded_signup'))) {
      return NextResponse.json({ error: 'module_disabled' }, { status: 403 })
    }
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    const event = body?.event as SessionLogEvent | undefined
    if (!event || !BROWSER_EVENTS.has(event)) {
      return NextResponse.json({ error: 'invalid_event' }, { status: 400 })
    }
    const logged = await logSignupSession(supabaseAdmin(), {
      accountId,
      userId,
      event,
      wabaId: s(body?.waba_id, 64),
      phoneNumberId: s(body?.phone_number_id, 64),
      businessId: s(body?.business_id, 64),
      coexistence: event === 'finish_coexistence',
      currentStep: s(body?.current_step, 120),
      errorCode: s(body?.error_code, 64),
      errorMessage: s(body?.error_message, 500),
      metaSessionId: s(body?.session_id, 120),
    })
    return NextResponse.json({ logged })
  } catch (err) {
    return toErrorResponse(err)
  }
}
