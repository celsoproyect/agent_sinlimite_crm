import { NextResponse, after } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { appBaseUrl } from '@/lib/google-calendar/oauth'
import { newConfirmationCode, parseSignedRequest, purgeDueInstagramDeletions } from '@/lib/instagram/data-deletion'
import { fileMessengerDeletionForFacebookUser, messengerSigningSecrets } from '@/lib/messenger/data-deletion'

// Facebook Login "Data deletion request URL": answers { url,
// confirmation_code } as Meta requires and purges the Messenger data of
// every account where this person connected a Page right after. The
// person follows it at /data-deletion?code=FBD-….
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  const form = await request.formData().catch(() => null)
  const parsed = parseSignedRequest(form?.get('signed_request')?.toString(), messengerSigningSecrets())
  if (!parsed) return NextResponse.json({ error: 'invalid signed_request' }, { status: 400 })

  const db = supabaseAdmin()
  let code: string | null
  try {
    code = (await fileMessengerDeletionForFacebookUser(db, parsed.userId, 'deletion_request')).code
  } catch (err) {
    console.error('[messenger] data deletion request failed:', err instanceof Error ? err.message : 'unknown')
    return NextResponse.json({ error: 'failed' }, { status: 500 })
  }
  // Before migration 084 nothing can be tracked; Meta still needs a code.
  if (!code) {
    console.error('[messenger] data deletion request not tracked (migration 084 missing)')
    code = newConfirmationCode('FBD')
  }
  // The queue drain handles both platforms (purgeMessengerData for 'messenger' rows).
  after(async () => {
    const done = await purgeDueInstagramDeletions(db)
    if (done > 0) console.log('[meta] data deletions completed', done)
  })
  const base = appBaseUrl() || new URL(request.url).origin
  return NextResponse.json({ url: `${base}/data-deletion?code=${encodeURIComponent(code)}`, confirmation_code: code })
}
