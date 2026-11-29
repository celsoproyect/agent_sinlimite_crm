import { NextResponse, after } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { appBaseUrl } from '@/lib/google-calendar/oauth'
import {
  fileDeletionForMetaUser,
  instagramSigningSecrets,
  newConfirmationCode,
  parseSignedRequest,
  purgeDueInstagramDeletions,
} from '@/lib/instagram/data-deletion'
import { safeErrorSummary } from '@/lib/meta/log'

// Meta's "Data deletion request URL": answers { url, confirmation_code }
// as Meta requires and purges the account's Instagram data right after
// (migration 084). The person can follow it at /data-deletion?code=….
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  const form = await request.formData().catch(() => null)
  const parsed = parseSignedRequest(form?.get('signed_request')?.toString(), instagramSigningSecrets())
  if (!parsed) return NextResponse.json({ error: 'invalid signed_request' }, { status: 400 })

  const db = supabaseAdmin()
  let code: string | null
  try {
    code = (await fileDeletionForMetaUser(db, parsed.userId, 'deletion_request')).code
  } catch (err) {
    console.error('[instagram] data deletion request failed:', safeErrorSummary(err))
    return NextResponse.json({ error: 'failed' }, { status: 500 })
  }
  // Before migration 084 nothing can be tracked; Meta still needs a code.
  if (!code) {
    console.error('[instagram] data deletion request not tracked (migration 084 missing) for', parsed.userId)
    code = newConfirmationCode()
  }
  after(async () => {
    const done = await purgeDueInstagramDeletions(db)
    if (done > 0) console.log('[instagram] data deletions completed', done)
  })
  const base = appBaseUrl() || new URL(request.url).origin
  return NextResponse.json({ url: `${base}/data-deletion?code=${encodeURIComponent(code)}`, confirmation_code: code })
}
