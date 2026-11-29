import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { parseSignedRequest } from '@/lib/instagram/data-deletion'
import { fileMessengerDeletionForFacebookUser, messengerSigningSecrets } from '@/lib/messenger/data-deletion'

// Facebook Login "Deauthorize callback URL": the person removed the app
// from their Facebook account. Page tokens are deleted now and the
// Messenger data is purged in 30 days unless the Page connects again
// (migration 085, same queue as Instagram).
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  const form = await request.formData().catch(() => null)
  const parsed = parseSignedRequest(form?.get('signed_request')?.toString(), messengerSigningSecrets())
  if (!parsed) return NextResponse.json({ error: 'invalid signed_request' }, { status: 400 })
  try {
    const { accounts } = await fileMessengerDeletionForFacebookUser(supabaseAdmin(), parsed.userId, 'deauthorized')
    console.log('[messenger] deauthorized; accounts affected:', accounts)
  } catch (err) {
    console.error('[messenger] deauthorize failed:', err instanceof Error ? err.message : 'unknown')
    return NextResponse.json({ error: 'failed' }, { status: 500 })
  }
  return NextResponse.json({ ok: true })
}
