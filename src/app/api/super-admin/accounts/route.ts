// ============================================================
// GET  /api/super-admin/accounts
// POST /api/super-admin/accounts — "Crear cuenta de cliente" (migration
//      088): creates the owner's login (already confirmed, temporary
//      password they're asked to change) and its account with name,
//      business type and plan in one go. Body:
//        business_name, owner_name?, email, password (≥8),
//        plan_id (required), business_type?,
//        status 'trial' (+ trial_days, default 14) | 'active'
//        (+ expires_on YYYY-MM-DD, or null = no date)
//      Answers { account_id, login_url, email } or 409 email_exists.
//
//
// GET lists every account on the platform (id + name + enabled_modules),
// for the account picker in the super-admin Users panel and the
// Modules panel's per-account toggle list. Super admin only — a
// client's own admin/owner has no reason to see other tenants'
// account names.
// ============================================================

import { NextResponse } from 'next/server'

import { requireSuperAdmin, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/super-admin/admin-client'
import { isBusinessType } from '@/lib/accounts/business-types'
import { publicBaseUrl } from '@/lib/accounts/base-url'
import {
  EMAIL_RE,
  MIN_PASSWORD_LENGTH,
  cleanText,
  normalizeEmail,
  provisionAccount,
  trialExpiry,
} from '@/lib/accounts/provision'
import { endOfBusinessDay } from '@/lib/plans/parse'
import { TRIAL_DAYS } from '@/lib/plans/types'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

export async function GET() {
  try {
    await requireSuperAdmin()

    const { data, error } = await supabaseAdmin()
      .from('accounts')
      .select('id, name, enabled_modules')
      .order('name', { ascending: true })

    if (error) {
      console.error('[GET /api/super-admin/accounts] fetch error:', error)
      return NextResponse.json(
        { error: 'Failed to load accounts' },
        { status: 500 },
      )
    }

    return NextResponse.json({ accounts: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}

function bad(error: string, code?: string) {
  return NextResponse.json({ error, ...(code ? { code } : {}) }, { status: 400 })
}

export async function POST(request: Request) {
  try {
    const { userId } = await requireSuperAdmin()
    const limit = checkRateLimit(`createAccount:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>
    const businessName = cleanText(body.business_name)
    const ownerName = cleanText(body.owner_name)
    const email = normalizeEmail(body.email)
    const password = typeof body.password === 'string' ? body.password : ''
    const planId = typeof body.plan_id === 'string' ? body.plan_id : ''
    const businessType = body.business_type == null || body.business_type === '' ? null : body.business_type
    const status = body.status === 'active' ? 'active' : body.status === 'trial' ? 'trial' : null

    if (!businessName) return bad('business_name is required', 'business_name_required')
    if (!EMAIL_RE.test(email)) return bad('A valid email is required', 'invalid_email')
    if (password.length < MIN_PASSWORD_LENGTH) return bad('Password too short', 'password_too_short')
    if (!planId) return bad('plan_id is required', 'plan_required')
    if (businessType !== null && !isBusinessType(businessType)) return bad('invalid business_type')
    if (!status) return bad("status must be 'trial' or 'active'")

    let expiresAt: string | null = null
    if (status === 'trial') {
      const days = Number(body.trial_days ?? TRIAL_DAYS)
      if (!Number.isInteger(days) || days < 1 || days > 365) return bad('trial_days must be 1-365')
      expiresAt = trialExpiry(days)
    } else if (typeof body.expires_on === 'string' && body.expires_on) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(body.expires_on)) return bad('expires_on must be YYYY-MM-DD')
      expiresAt = endOfBusinessDay(body.expires_on).toISOString()
    }

    const admin = supabaseAdmin()
    const { data: plan, error: planErr } = await admin
      .from('plans')
      .select('id')
      .eq('id', planId)
      .maybeSingle()
    if (planErr) {
      console.error('[POST /api/super-admin/accounts] plan lookup error:', planErr)
      return NextResponse.json({ error: 'Failed to create the account' }, { status: 500 })
    }
    if (!plan) return bad('Plan not found', 'plan_not_found')

    const { data: created, error: createErr } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: {
        full_name: ownerName || businessName,
        must_change_password: true,
      },
      // The server-side copy (users can't edit app_metadata): the wizard
      // and the dashboard read this one first (see password-flag.ts).
      app_metadata: { must_change_password: true },
    })
    if (createErr || !created?.user) {
      const exists =
        createErr?.code === 'email_exists' || /already.*registered|exists/i.test(createErr?.message ?? '')
      if (exists) {
        return NextResponse.json(
          { error: 'That email already has a login', code: 'email_exists' },
          { status: 409 },
        )
      }
      console.error('[POST /api/super-admin/accounts] createUser error:', createErr)
      return NextResponse.json({ error: 'Failed to create the login' }, { status: 500 })
    }

    const result = await provisionAccount(admin, {
      userId: created.user.id,
      accountName: businessName,
      businessType,
      planId,
      status,
      expiresAt,
    })
    if (!result.ok) {
      return NextResponse.json({ error: 'Failed to create the account', code: result.error }, { status: 500 })
    }

    // The owner's profile name (the trigger used the same full_name).
    if (ownerName) {
      const { error } = await admin
        .from('profiles')
        .update({ full_name: ownerName })
        .eq('user_id', created.user.id)
      if (error) console.error('[POST /api/super-admin/accounts] profile name error:', error.message)
    }

    return NextResponse.json({
      account_id: result.accountId,
      email,
      login_url: `${publicBaseUrl(request)}/login`,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

