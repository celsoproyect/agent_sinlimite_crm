// ============================================================
// /api/auth/signup — public signup with a free trial (migration 088).
//
//   GET   { open, site_key, trial_days, plans, default_plan_id } — whether
//         the signup page shows the form. Open = Super admin → Registro
//         switch on + a default plan. `site_key` is null while the
//         Turnstile keys aren't set (then there is no captcha).
//   POST  { full_name, business_name, business_type, email, password,
//           plan_id?, captcha_token, accept_terms, website (honeypot) }
//         Two ways in:
//         - no plan_id ("Prueba gratis 14 días" on the website): the
//           default plan (Super admin → Registro) as a free trial.
//         - plan_id = the plan picked with "Contratar plan"
//           (/signup?plan=…): no free days, ever. The account starts
//           pending payment (plan set, `plan_status = 'suspended'`, no
//           expiry) and waits on the blocking screen until the super
//           admin activates it (Cuentas y consumo → Plan) or the payment
//           gateway exists.
//
// Abuse protection, in order: per-IP and per-email rate limits, a
// honeypot field, the Turnstile captcha (verified here when its keys are
// set), then Supabase's
// own signup, which sends the confirmation email. The account gets the
// trial plan at once; the owner can't sign in until the email is
// confirmed (Supabase "Confirm email"). An email that already has a login
// gets the same answer as a new one, so the form can't be used to find
// out who is a customer.
//
// Anything that reaches Supabase's signup without this route (a direct
// API call) still gets an account, but a suspended one with no plan
// (handle_new_user in 088).
// ============================================================

import { NextResponse, after } from 'next/server'

import { createClient } from '@/lib/supabase/server'
import { supabaseAdmin } from '@/lib/super-admin/admin-client'
import { isBusinessType } from '@/lib/accounts/business-types'
import { clientIp, publicBaseUrl } from '@/lib/accounts/base-url'
import {
  EMAIL_RE,
  MIN_PASSWORD_LENGTH,
  cleanText,
  normalizeEmail,
  provisionAccount,
  trialExpiry,
} from '@/lib/accounts/provision'
import {
  loadSignupPlans,
  loadSignupSettings,
  pickSignupPlan,
  signupOpen,
} from '@/lib/accounts/signup-settings'
import { captchaConfigured, turnstileSiteKey, verifyTurnstile } from '@/lib/accounts/turnstile'
import { superAdminRecipients } from '@/lib/plans/alerts'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

function fail(code: string, status = 400) {
  return NextResponse.json({ error: code, code }, { status })
}

export async function GET(request: Request) {
  const limit = checkRateLimit(`signupStatus:${clientIp(request)}`, RATE_LIMITS.signupStatus)
  if (!limit.success) return rateLimitResponse(limit)
  const admin = supabaseAdmin()
  const settings = await loadSignupSettings(admin)
  const open = signupOpen(settings)
  const plans = open ? await loadSignupPlans(admin) : []
  return NextResponse.json({
    open,
    site_key: open && captchaConfigured() ? turnstileSiteKey() : null,
    trial_days: open ? settings.trialDays : null,
    plans,
    default_plan_id: open ? settings.planId : null,
  })
}

/** Tell the super admins a new account signed up. Best-effort. */
async function notifySuperAdmins(
  businessName: string,
  email: string,
  signup: { trialDays: number } | { pendingPlan: string },
) {
  try {
    const admin = supabaseAdmin()
    const supers = await superAdminRecipients(admin)
    if (supers.length === 0) return
    const { error } = await admin.from('notifications').insert(
      supers.map((s) => ({
        account_id: s.account_id,
        user_id: s.user_id,
        type: 'plan_alert',
        title:
          'pendingPlan' in signup
            ? `Nueva cuenta pendiente de pago: ${businessName}`
            : `Nueva cuenta de prueba: ${businessName}`,
        body:
          'pendingPlan' in signup
            ? `${email} contrató el plan ${signup.pendingPlan}. Cobra y actívalo en Super admin → Cuentas y consumo → Plan.`
            : `${email} se registró con ${signup.trialDays} días de prueba. Confirma su correo antes de entrar.`,
      })),
    )
    if (error) console.error('[signup] super admin notification failed:', error.message)
  } catch (err) {
    console.error('[signup] super admin notification failed:', err)
  }
}

export async function POST(request: Request) {
  const ip = clientIp(request)
  const ipLimit = checkRateLimit(`publicSignup:${ip}`, RATE_LIMITS.publicSignup)
  if (!ipLimit.success) return rateLimitResponse(ipLimit)

  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>

  // Honeypot: a hidden field people never fill. Answer like a success.
  if (typeof body.website === 'string' && body.website.trim() !== '') {
    return NextResponse.json({ ok: true, confirm_email: true })
  }

  const admin = supabaseAdmin()
  const settings = await loadSignupSettings(admin)
  if (!signupOpen(settings) || !settings.planId) return fail('signup_closed', 403)

  const fullName = cleanText(body.full_name)
  const businessName = cleanText(body.business_name)
  const email = normalizeEmail(body.email)
  const password = typeof body.password === 'string' ? body.password : ''
  const businessType = isBusinessType(body.business_type) ? body.business_type : 'general'

  if (!fullName) return fail('name_required')
  if (!businessName) return fail('business_name_required')
  if (!EMAIL_RE.test(email) || email.length > 254) return fail('invalid_email')
  if (password.length < MIN_PASSWORD_LENGTH || password.length > 72) return fail('password_too_short')
  if (body.accept_terms !== true) return fail('terms_required')

  const emailLimit = checkRateLimit(`publicSignupEmail:${email}`, RATE_LIMITS.publicSignupEmail)
  if (!emailLimit.success) return rateLimitResponse(emailLimit)

  if (captchaConfigured()) {
    const captcha = await verifyTurnstile(typeof body.captcha_token === 'string' ? body.captcha_token : '', ip)
    if (!captcha.ok) return fail('captcha_failed')
  }

  const chosen = 'plan_id' in body ? pickSignupPlan(await loadSignupPlans(admin), body.plan_id) : null
  const planId = chosen?.id ?? settings.planId
  // The free days belong to "Prueba gratis" only (no plan picked).
  const trial = !chosen

  const supabase = await createClient()
  const base = publicBaseUrl(request)
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: { full_name: fullName },
      emailRedirectTo: `${base}/auth/callback?next=/onboarding&from=signup`,
    },
  })
  if (error) {
    const code = (error as { code?: string }).code
    if (code === 'over_email_send_rate_limit' || error.status === 429) return fail('email_rate_limited', 429)
    if (code === 'weak_password') return fail('weak_password')
    if (code === 'user_already_exists' || code === 'email_exists') {
      return NextResponse.json({ ok: true, confirm_email: true })
    }
    if (code === 'signup_disabled') return fail('signup_closed', 403)
    console.error('[POST /api/auth/signup] signUp error:', error)
    return fail('signup_failed', 500)
  }

  const user = data.user
  // No identities = the email already has a login (Supabase hides it).
  if (!user || (user.identities && user.identities.length === 0)) {
    return NextResponse.json({ ok: true, confirm_email: true })
  }

  // The same unconfirmed email signing up again: its account already has
  // its trial, so it isn't restarted.
  const { data: existing } = await admin
    .from('accounts')
    .select('id, plan_id')
    .eq('owner_user_id', user.id)
    .maybeSingle()
  if (!existing?.plan_id) {
    const result = await provisionAccount(admin, {
      userId: user.id,
      accountName: businessName,
      businessType,
      planId,
      status: trial ? 'trial' : 'suspended',
      expiresAt: trial ? trialExpiry(settings.trialDays) : null,
    })
    if (!result.ok) {
      // The user was removed; drop the session a no-confirm project set.
      await supabase.auth.signOut().catch(() => undefined)
      return fail('signup_failed', 500)
    }
    const signup = trial ? { trialDays: settings.trialDays } : { pendingPlan: chosen?.name ?? '' }
    after(() => notifySuperAdmins(businessName, email, signup))
  }

  // With "Confirm email" off in Supabase the user is signed in already.
  return NextResponse.json({ ok: true, confirm_email: !data.session })
}
