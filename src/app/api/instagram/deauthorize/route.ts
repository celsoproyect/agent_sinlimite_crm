import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { fileDeletionForMetaUser, instagramSigningSecrets, parseSignedRequest } from '@/lib/instagram/data-deletion'
import { safeErrorSummary } from '@/lib/meta/log'

// Meta's "Deauthorize callback URL": the Instagram account removed the
// app. The token is deleted now and the Instagram data is purged in 30
// days unless the account connects again (migration 084).
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  const form = await request.formData().catch(() => null)
  const parsed = parseSignedRequest(form?.get('signed_request')?.toString(), instagramSigningSecrets())
  if (!parsed) return NextResponse.json({ error: 'invalid signed_request' }, { status: 400 })
  try {
    const { accountId } = await fileDeletionForMetaUser(supabaseAdmin(), parsed.userId, 'deauthorized')
    console.log('[instagram] deauthorized', parsed.userId, accountId ?? '(no connection)')
  } catch (err) {
    console.error('[instagram] deauthorize failed:', safeErrorSummary(err))
    return NextResponse.json({ error: 'failed' }, { status: 500 })
  }
  return NextResponse.json({ ok: true })
}
