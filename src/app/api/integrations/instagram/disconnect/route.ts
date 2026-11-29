import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { fileInstagramDeletion } from '@/lib/instagram/data-deletion'
import { unsubscribeInstagramWebhooks } from '@/lib/instagram/api'
import { loadInstagramConnection } from '@/lib/instagram/connection'

// Forget the Instagram connection: webhooks are unsubscribed, the token
// is deleted now and new DMs stop arriving. What came from Instagram (conversations, comments,
// posts, Instagram-only contacts) is purged in 30 days unless the same
// Instagram account connects again first, as the privacy policy says
// (migration 084).
export async function DELETE() {
  try {
    const { accountId } = await requireRole('admin')
    const db = supabaseAdmin()
    const { data: conn } = await db.from('instagram_connections').select('ig_user_id').eq('account_id', accountId).maybeSingle()
    if (!conn) return NextResponse.json({ ok: true })
    // Stop Meta's webhooks for this account before the token goes
    // (best-effort: Meta may already have revoked it).
    const live = await loadInstagramConnection(db, accountId).catch(() => null)
    if (live) await unsubscribeInstagramWebhooks(live.accessToken)
    await fileInstagramDeletion(db, { accountId, platformUserId: conn.ig_user_id as string, reason: 'disconnected' })
    const { data: still } = await db.from('instagram_connections').select('account_id').eq('account_id', accountId).maybeSingle()
    if (still) return NextResponse.json({ error: 'No se pudo desconectar.' }, { status: 500 })
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
