import { NextResponse, after } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { accountModuleEnabled } from '@/lib/modules-server'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import {
  completeEmbeddedSignup,
  logSignupSession,
  requestCoexistenceSyncs,
} from '@/lib/whatsapp/embedded-signup'

const s = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')

// POST /api/whatsapp/embedded-signup/complete
// { code, waba_id, phone_number_id?, business_id?, coexistence, pin? }
// Exchanges the code, subscribes the app to the WABA, registers a new
// number (never a Coexistence one) and saves the encrypted token on the
// caller's account. Owners/admins only.
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    if (!(await accountModuleEnabled(supabase, accountId, 'whatsapp_embedded_signup'))) {
      return NextResponse.json({ error: 'module_disabled' }, { status: 403 })
    }
    const limit = checkRateLimit(`wa-es:${accountId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
    if (!body) return NextResponse.json({ error: 'invalid_input' }, { status: 400 })
    const coexistence = body.coexistence === true
    const db = supabaseAdmin()
    const result = await completeEmbeddedSignup(db, {
      accountId,
      userId,
      code: s(body.code),
      wabaId: s(body.waba_id),
      phoneNumberId: s(body.phone_number_id) || null,
      businessId: s(body.business_id) || null,
      coexistence,
      pin: s(body.pin) || null,
    })

    after(() =>
      logSignupSession(db, {
        accountId,
        userId,
        event: result.ok ? 'completed' : 'failed',
        wabaId: s(body.waba_id) || null,
        phoneNumberId: result.ok ? result.phoneNumberId : s(body.phone_number_id) || null,
        businessId: s(body.business_id) || null,
        coexistence,
        errorCode: result.ok ? null : result.metaCode ? `${result.error}:${result.metaCode}` : result.error,
        errorMessage: result.ok ? null : result.message,
      }),
    )

    if (!result.ok) {
      // The technical message stays in the session log; the browser shows its own text.
      return NextResponse.json(
        { error: result.error, meta_code: result.metaCode ?? null, message: result.message },
        { status: result.status },
      )
    }
    if (result.coexistence) {
      const { token, phoneNumberId } = result
      after(() => requestCoexistenceSyncs(db, { accountId, phoneNumberId, token }))
    }
    return NextResponse.json({
      connected: true,
      phoneNumberId: result.phoneNumberId,
      wabaId: result.wabaId,
      displayPhoneNumber: result.displayPhoneNumber,
      verifiedName: result.verifiedName,
      coexistence: result.coexistence,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
