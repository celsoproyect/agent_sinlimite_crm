import { NextResponse } from 'next/server'
import { requireRole } from '@/lib/auth/account'
import { accountModuleEnabled } from '@/lib/modules-server'
import { appBaseUrl } from '@/lib/google-calendar/oauth'
import { buildMessengerAuthUrl, messengerConfigured, signMessengerState } from '@/lib/messenger/api'

// Canales → Facebook Messenger → "Conectar": sends the admin to Facebook
// Login for Business. The signed `state` ties the callback to this
// account and user.
export async function GET(request: Request) {
  const base = appBaseUrl() || new URL(request.url).origin
  const back = (status: string) => NextResponse.redirect(`${base}/channels?messenger=${status}`)
  if (!messengerConfigured()) return back('not_configured')
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    if (!(await accountModuleEnabled(supabase, accountId, 'messenger'))) return back('forbidden')
    return NextResponse.redirect(buildMessengerAuthUrl(signMessengerState(accountId, userId)))
  } catch {
    return back('forbidden')
  }
}
