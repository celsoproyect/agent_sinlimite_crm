// ============================================================
// /api/super-admin/signup — Super admin → Registro (migration 088).
//
//   GET  the public signup settings, the plans to pick the trial from,
//        whether the captcha keys are set and the public signup link.
//   PUT  { enabled?, plan_id?, trial_days? }. Opening signup needs an
//        active default plan (409 plan_required). The Turnstile captcha
//        is optional: it is checked as soon as its keys are set.
// ============================================================

import { NextResponse } from 'next/server'

import { requireSuperAdmin, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/super-admin/admin-client'
import { publicBaseUrl } from '@/lib/accounts/base-url'
import { loadSignupSettings, signupOpen } from '@/lib/accounts/signup-settings'
import { captchaConfigured } from '@/lib/accounts/turnstile'
import { PLAN_COLUMNS, normalizePlan } from '@/lib/plans/server'

async function payload(request: Request) {
  const admin = supabaseAdmin()
  const [settings, plansRes] = await Promise.all([
    loadSignupSettings(admin),
    admin.from('plans').select(PLAN_COLUMNS).order('sort_order').order('price'),
  ])
  return {
    migrated: settings.migrated,
    enabled: settings.enabled,
    plan_id: settings.planId,
    plan_name: settings.planName,
    trial_days: settings.trialDays,
    open: signupOpen(settings),
    captcha_configured: captchaConfigured(),
    signup_url: `${publicBaseUrl(request)}/signup`,
    callback_url: `${publicBaseUrl(request)}/auth/callback`,
    plans: ((plansRes.data ?? []) as Record<string, unknown>[]).map(normalizePlan),
  }
}

export async function GET(request: Request) {
  try {
    await requireSuperAdmin()
    return NextResponse.json(await payload(request))
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function PUT(request: Request) {
  try {
    await requireSuperAdmin()
    const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>
    const admin = supabaseAdmin()
    const current = await loadSignupSettings(admin)
    if (!current.migrated) {
      return NextResponse.json(
        { error: 'Migration 088 has not run', code: 'signup_not_migrated' },
        { status: 503 },
      )
    }

    const update: Record<string, unknown> = {}
    let planId = current.planId
    if ('plan_id' in body) {
      if (body.plan_id === null || body.plan_id === '') {
        planId = null
      } else if (typeof body.plan_id === 'string') {
        const { data: plan } = await admin
          .from('plans')
          .select('id, is_active')
          .eq('id', body.plan_id)
          .maybeSingle()
        if (!plan || !(plan as { is_active: boolean }).is_active) {
          return NextResponse.json({ error: 'Plan not found or inactive', code: 'plan_not_found' }, { status: 400 })
        }
        planId = (plan as { id: string }).id
      } else {
        return NextResponse.json({ error: 'plan_id must be a string or null' }, { status: 400 })
      }
      update.signup_plan_id = planId
    }
    if ('trial_days' in body) {
      const days = Number(body.trial_days)
      if (!Number.isInteger(days) || days < 1 || days > 90) {
        return NextResponse.json({ error: 'trial_days must be 1-90', code: 'invalid_trial_days' }, { status: 400 })
      }
      update.signup_trial_days = days
    }
    const enabled = 'enabled' in body ? body.enabled === true : current.enabled
    if ('enabled' in body) update.signup_enabled = enabled
    if (enabled && !planId) {
      return NextResponse.json({ error: 'Pick a trial plan first', code: 'plan_required' }, { status: 409 })
    }
    if (Object.keys(update).length === 0) {
      return NextResponse.json({ error: 'Nothing to change' }, { status: 400 })
    }

    // platform_settings is a single row (id = true, migration 040).
    const { data, error } = await admin
      .from('platform_settings')
      .update(update)
      .eq('id', true)
      .select('id')
    if (error || !data || data.length === 0) {
      console.error('[PUT /api/super-admin/signup] error:', error ?? 'no rows')
      return NextResponse.json({ error: 'Failed to save' }, { status: 500 })
    }
    return NextResponse.json(await payload(request))
  } catch (err) {
    return toErrorResponse(err)
  }
}
