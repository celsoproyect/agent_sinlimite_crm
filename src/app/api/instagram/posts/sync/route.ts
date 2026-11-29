import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { loadInstagramConnection } from '@/lib/instagram/connection'
import { syncInstagramPosts } from '@/lib/instagram/comments'
import { commentRulesGuard, facebookCommentsEnabled } from '@/lib/instagram/page-api'
import { accountModuleEnabled } from '@/lib/modules-server'
import { loadMessengerConnection } from '@/lib/messenger/connection'
import { syncFacebookPosts } from '@/lib/messenger/comments'

// "Sincronizar": pulls the latest Instagram posts and reels, and the
// Facebook Page's posts (module `facebook_comments`, 086), now. Admins only.
export async function POST() {
  const guard = await commentRulesGuard('admin')
  if ('response' in guard) return guard.response
  const admin = supabaseAdmin()
  const accountId = guard.ctx.accountId
  const [instagramOn, facebookOn] = await Promise.all([
    accountModuleEnabled(admin, accountId, 'instagram'),
    facebookCommentsEnabled(admin, accountId),
  ])
  const conn = instagramOn ? await loadInstagramConnection(admin, accountId) : null
  const fbConn = facebookOn ? await loadMessengerConnection(admin, accountId) : null
  if (!conn && !fbConn) return NextResponse.json({ error: 'not_connected' }, { status: 409 })
  try {
    let count = 0
    if (conn) count += await syncInstagramPosts(admin, conn)
    if (fbConn) count += await syncFacebookPosts(admin, fbConn)
    return NextResponse.json({ ok: true, count })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (/does not exist|schema cache/i.test(message)) return NextResponse.json({ error: 'needs_migration' }, { status: 503 })
    return NextResponse.json({ error: message }, { status: 502 })
  }
}
