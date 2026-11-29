import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { deletionStatusHtml, loadDeletionStatus } from '@/lib/instagram/data-deletion'
import { LEGAL_OWNER, LEGAL_SITE_URL } from '@/lib/legal'

// Public status page of a Meta data deletion (the `url` the data
// deletion callback returns). No login: the code is the only key.
export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  const raw = new URL(request.url).searchParams.get('code')?.trim().toUpperCase() ?? null
  const code = raw && /^(IGD|FBD)-[A-Z0-9]{6,20}$/.test(raw) ? raw : null
  const record = code ? await loadDeletionStatus(supabaseAdmin(), code) : null
  return new NextResponse(deletionStatusHtml(record, raw ? (code ?? raw.slice(0, 24)) : null, { owner: LEGAL_OWNER, site: LEGAL_SITE_URL }), {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' },
  })
}
