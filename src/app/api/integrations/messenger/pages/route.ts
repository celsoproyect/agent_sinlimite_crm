import { NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { logMetaError } from '@/lib/meta/log'
import { listFacebookPages } from '@/lib/messenger/api'
import { openPendingLogin, PENDING_COOKIE } from '@/lib/messenger/connect'

// The Pages the person can connect, while they choose (after the
// callback). Names and photos only: Page tokens never reach the browser.
export async function GET() {
  try {
    const { accountId, userId } = await requireRole('admin')
    const pending = openPendingLogin((await cookies()).get(PENDING_COOKIE)?.value, { accountId, userId })
    if (!pending) return NextResponse.json({ error: 'expired' }, { status: 410 })
    try {
      const pages = await listFacebookPages(pending.userToken)
      return NextResponse.json({
        pages: pages.map((p) => ({ id: p.id, name: p.name, pictureUrl: p.pictureUrl, canMessage: p.canMessage })),
      })
    } catch (err) {
      logMetaError('messenger', 'listing pages failed', err)
      return NextResponse.json({ error: 'meta_error' }, { status: 502 })
    }
  } catch (err) {
    return toErrorResponse(err)
  }
}
