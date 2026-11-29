import { NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { accountModuleEnabled } from '@/lib/modules-server'
import { logMetaError } from '@/lib/meta/log'
import { listFacebookPages } from '@/lib/messenger/api'
import { connectMessengerPage, openPendingLogin, PENDING_COOKIE } from '@/lib/messenger/connect'

// Connects the Page the person picked. The Page token is read again from
// Meta with the pending user token, so the browser only sends an id.
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    if (!(await accountModuleEnabled(supabase, accountId, 'messenger'))) {
      return NextResponse.json({ error: 'module_disabled' }, { status: 403 })
    }
    const body = (await request.json().catch(() => ({}))) as { page_id?: unknown }
    const pageId = typeof body.page_id === 'string' ? body.page_id.trim() : ''
    if (!/^\d{1,30}$/.test(pageId)) return NextResponse.json({ error: 'page_id required' }, { status: 400 })

    const jar = await cookies()
    const pending = openPendingLogin(jar.get(PENDING_COOKIE)?.value, { accountId, userId })
    if (!pending) return NextResponse.json({ error: 'expired' }, { status: 410 })

    let page
    try {
      page = (await listFacebookPages(pending.userToken)).find((p) => p.id === pageId)
    } catch (err) {
      logMetaError('messenger', 'listing pages failed', err)
      return NextResponse.json({ error: 'meta_error' }, { status: 502 })
    }
    if (!page) return NextResponse.json({ error: 'page_not_found' }, { status: 404 })

    const result = await connectMessengerPage(supabaseAdmin(), { accountId, userId, fbUserId: pending.fbUserId, page })
    const res = NextResponse.json(
      { result },
      { status: result === 'connected' ? 200 : result === 'in_use' ? 409 : result === 'migration' ? 503 : 400 },
    )
    if (result === 'connected') res.cookies.delete({ name: PENDING_COOKIE, path: '/api/integrations/messenger' })
    return res
  } catch (err) {
    return toErrorResponse(err)
  }
}
