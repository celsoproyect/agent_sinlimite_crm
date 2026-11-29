import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { accountModuleEnabled } from '@/lib/modules-server'
import {
  commentRulesGuard,
  facebookCommentsEnabled,
  instagramDbError,
  isMissingInstagramSchema,
  isPostId,
} from '@/lib/instagram/page-api'

// The comment log: every comment received and what the system did with it,
// on Instagram and on the Facebook Page (`channel`, migration 086; each
// channel only while its module is on and its account/Page is connected:
// after "Desconectar" nothing of the old account shows while its purge waits).
// ?status=replied|no_match|skipped|error, ?media=<media or post id>. Any member.
export async function GET(request: Request) {
  const guard = await commentRulesGuard('viewer')
  if ('response' in guard) return guard.response
  const { ctx } = guard
  const url = new URL(request.url)
  const status = url.searchParams.get('status')
  const media = url.searchParams.get('media')
  const admin = supabaseAdmin()
  const [instagramOn, facebookOn, igConn, fbConn] = await Promise.all([
    accountModuleEnabled(ctx.supabase, ctx.accountId, 'instagram'),
    facebookCommentsEnabled(ctx.supabase, ctx.accountId),
    admin.from('instagram_connections').select('account_id').eq('account_id', ctx.accountId).maybeSingle(),
    admin.from('messenger_connections').select('account_id').eq('account_id', ctx.accountId).maybeSingle(),
  ])
  const showInstagram = instagramOn && !!igConn.data
  const showFacebook = facebookOn && !!fbConn.data

  // `*` so `channel` comes along once 086 has run (before it, every row is Instagram).
  let query = ctx.supabase
    .from('instagram_comments')
    .select('*')
    .eq('account_id', ctx.accountId)
    .order('created_at', { ascending: false })
    .limit(300)
  if (status && /^[a-z_]{2,20}$/.test(status)) query = query.eq('status', status)
  if (media && isPostId(media)) query = query.eq('media_id', media)

  const { data, error } = await query
  if (error) {
    if (isMissingInstagramSchema(error.code)) return NextResponse.json({ migrated: false, comments: [] })
    return instagramDbError(error)
  }
  const comments = ((data ?? []) as Record<string, unknown>[])
    .map((row) => ({ ...row, channel: (row.channel as string | undefined) ?? 'instagram' }))
    .filter((row) => (row.channel === 'facebook' ? showFacebook : showInstagram))
  return NextResponse.json({ migrated: true, comments })
}
