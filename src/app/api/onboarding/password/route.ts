// ============================================================
// POST /api/onboarding/password { password } — the start wizard's
// "change your temporary password" step.
//
// The password is changed with the caller's own session (so the session
// stays signed in, same as the browser's updateUser), then both copies of
// `must_change_password` are cleared: user_metadata (old logins) and
// app_metadata (service role only, see src/lib/accounts/password-flag.ts).
// The flag only clears after the password really changed.
// ============================================================

import { NextResponse } from 'next/server'

import { createClient } from '@/lib/supabase/server'
import { supabaseAdmin } from '@/lib/super-admin/admin-client'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

const MIN_LENGTH = 8
const MAX_LENGTH = 72 // bcrypt only uses the first 72 bytes

function fail(code: string, status: number) {
  return NextResponse.json({ error: code, code }, { status })
}

export async function POST(request: Request) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return fail('unauthorized', 401)

  const limit = checkRateLimit(`onboardingPassword:${user.id}`, RATE_LIMITS.adminAction)
  if (!limit.success) return rateLimitResponse(limit)

  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>
  const password = typeof body.password === 'string' ? body.password : ''
  if (password.length < MIN_LENGTH) return fail('password_too_short', 400)
  if (password.length > MAX_LENGTH) return fail('password_too_long', 400)

  const { error } = await supabase.auth.updateUser({
    password,
    data: { must_change_password: false },
  })
  if (error) {
    const code = error.code ?? ''
    if (code === 'same_password' || code === 'weak_password') return fail(code, 422)
    if (code === 'reauthentication_needed') return fail(code, 403)
    console.error('[onboarding/password] updateUser error:', error.message)
    return fail('save_failed', 500)
  }

  const { error: flagError } = await supabaseAdmin().auth.admin.updateUserById(user.id, {
    app_metadata: { must_change_password: false },
  })
  if (flagError) {
    console.error('[onboarding/password] app_metadata clear failed:', flagError.message)
    return fail('save_failed', 500)
  }

  return NextResponse.json({ ok: true })
}
