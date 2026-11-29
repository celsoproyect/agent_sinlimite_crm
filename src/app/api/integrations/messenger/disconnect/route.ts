import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { unsubscribeMessengerPage } from '@/lib/messenger/api'
import { loadMessengerConnection } from '@/lib/messenger/connection'
import { fileMessengerDeletion, tagFacebookUser } from '@/lib/messenger/data-deletion'

// Forget the Facebook Page: the app stops receiving its webhooks, the
// Page token is deleted now and what came from Messenger is purged in
// 30 days unless the same Page connects again first (privacy policy §5).
export async function DELETE() {
  try {
    const { accountId } = await requireRole('admin')
    const db = supabaseAdmin()
    const conn = await loadMessengerConnection(db, accountId)
    if (!conn) {
      // Also covers a row whose token can't be decrypted: drop it anyway.
      await db.from('messenger_connections').delete().eq('account_id', accountId)
      return NextResponse.json({ ok: true })
    }
    // Best-effort: Meta may already have revoked the token.
    await unsubscribeMessengerPage(conn.pageId, conn.accessToken)
    const code = await fileMessengerDeletion(db, { accountId, platformUserId: conn.pageId, reason: 'disconnected' })
    if (code) await tagFacebookUser(db, code, conn.fbUserId)
    const { data: still } = await db.from('messenger_connections').select('account_id').eq('account_id', accountId).maybeSingle()
    if (still) return NextResponse.json({ error: 'No se pudo desconectar.' }, { status: 500 })
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
