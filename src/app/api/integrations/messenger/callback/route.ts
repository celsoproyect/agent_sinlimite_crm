import { NextResponse } from 'next/server'
import { getCurrentAccount } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { appBaseUrl } from '@/lib/google-calendar/oauth'
import { logMetaError } from '@/lib/meta/log'
import {
  exchangeMessengerCode,
  fetchFacebookUserId,
  listFacebookPages,
  verifyMessengerState,
  type FacebookPage,
} from '@/lib/messenger/api'
import { connectMessengerPage, PENDING_COOKIE, PENDING_TTL_SECONDS, sealPendingLogin } from '@/lib/messenger/connect'

// Facebook redirects here after consent: code → long-lived user token →
// the Pages the person manages. One Page is connected right away; with
// several, the person picks one in Canales (the user token waits in a
// short-lived encrypted cookie, never in the database).
// Back to /channels?messenger=<status>.
export async function GET(request: Request) {
  const url = new URL(request.url)
  const base = appBaseUrl() || url.origin
  const back = (status: string) => NextResponse.redirect(`${base}/channels?messenger=${status}`)

  if (url.searchParams.get('error')) return back('denied')
  const state = verifyMessengerState(url.searchParams.get('state'))
  const code = url.searchParams.get('code')
  if (!state || !code) return back('error')

  // The browser that comes back must be the same user that started.
  try {
    const ctx = await getCurrentAccount()
    if (ctx.accountId !== state.accountId || ctx.userId !== state.userId) return back('error')
  } catch {
    return back('error')
  }

  let userToken: string
  let fbUserId: string | null
  let pages: FacebookPage[]
  try {
    ;({ userToken } = await exchangeMessengerCode(code))
    fbUserId = await fetchFacebookUserId(userToken)
    pages = await listFacebookPages(userToken)
  } catch (err) {
    logMetaError('messenger', 'connecting failed', err)
    return back('error')
  }

  const usable = pages.filter((p) => p.canMessage)
  if (usable.length === 0) return back('no_pages')

  if (usable.length === 1) {
    const result = await connectMessengerPage(supabaseAdmin(), {
      accountId: state.accountId,
      userId: state.userId,
      fbUserId,
      page: usable[0],
    })
    return back(result)
  }

  const res = back('choose')
  res.cookies.set(PENDING_COOKIE, sealPendingLogin({ accountId: state.accountId, userId: state.userId, fbUserId, userToken }), {
    httpOnly: true,
    secure: url.protocol === 'https:' || base.startsWith('https:'),
    sameSite: 'lax',
    path: '/api/integrations/messenger',
    maxAge: PENDING_TTL_SECONDS,
  })
  return res
}
