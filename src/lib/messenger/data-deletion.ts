// ============================================================
// Deleting the data received from Facebook Messenger (migration 085,
// same queue as Instagram: meta_data_deletions, platform 'messenger').
//
// Meta calls two URLs set in the app dashboard (Facebook Login for
// Business → Settings):
//   Deauthorize callback:   <base>/api/facebook/deauthorize
//   Data deletion request:  <base>/api/facebook/data-deletion
// Both POST a `signed_request` signed with META_APP_SECRET. Codes start
// with FBD- and the status page is the shared <base>/data-deletion?code=.
//
// Same promises as Instagram (website/privacidad.html §5): the Page
// token goes at once, the rest 30 days after a disconnect (unless the
// same Page is connected again) or right away on a deletion request.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import {
  DISCONNECT_PURGE_DAYS,
  isMissingSchema,
  newConfirmationCode,
  storagePathFromPublicUrl,
  type DeletionReason,
} from '@/lib/instagram/data-deletion'

const DAY_MS = 24 * 60 * 60 * 1000
const BATCH = 200

export function messengerSigningSecrets(): string[] {
  return [process.env.META_APP_SECRET].filter((s): s is string => !!s)
}

/** The Page an account has connected now, or null. */
export async function messengerConnectedPage(db: SupabaseClient, accountId: string): Promise<string | null> {
  const { data, error } = await db.from('messenger_connections').select('page_id').eq('account_id', accountId).maybeSingle()
  if (error && !isMissingSchema(error)) console.error('[messenger] page lookup failed:', error.message)
  return (data?.page_id as string | undefined) ?? null
}

/**
 * Files a deletion and deletes the Page token right away. Meta's
 * deletion request purges immediately; a disconnect or deauthorize
 * waits DISCONNECT_PURGE_DAYS. `platformUserId` is the Page id (so a
 * reconnect of the same Page cancels it). Returns the code, or null
 * when migration 084 hasn't run.
 */
export async function fileMessengerDeletion(
  db: SupabaseClient,
  opts: { accountId: string | null; platformUserId: string; reason: DeletionReason; now?: Date },
): Promise<string | null> {
  const now = opts.now ?? new Date()
  if (opts.accountId) {
    const { error } = await db.from('messenger_connections').delete().eq('account_id', opts.accountId)
    if (error && !isMissingSchema(error)) console.error('[messenger] deleting the token failed:', error.message)
  }
  const immediate = opts.reason === 'deletion_request'
  const code = newConfirmationCode('FBD')
  const { error } = await db.from('meta_data_deletions').insert({
    confirmation_code: code,
    platform: 'messenger',
    platform_user_id: opts.platformUserId,
    account_id: opts.accountId,
    reason: opts.reason,
    status: opts.accountId ? 'scheduled' : 'completed',
    purge_after: new Date(now.getTime() + (immediate ? 0 : DISCONNECT_PURGE_DAYS * DAY_MS)).toISOString(),
    completed_at: opts.accountId ? null : now.toISOString(),
    details: opts.accountId ? null : { note: 'no_data' },
  })
  if (error) {
    if (isMissingSchema(error)) console.warn('[messenger] meta_data_deletions missing (migration 084); deletion not queued')
    else console.error('[messenger] filing the deletion failed:', error.message)
    return null
  }
  return code
}

/**
 * Meta's Facebook Login callbacks carry the person's app-scoped user id.
 * One person may have connected Pages in several CRM accounts: each one
 * is filed. Returns the first code (Meta takes one).
 */
export async function fileMessengerDeletionForFacebookUser(
  db: SupabaseClient,
  fbUserId: string,
  reason: 'deletion_request' | 'deauthorized',
): Promise<{ code: string | null; accounts: number }> {
  const { data, error } = await db
    .from('messenger_connections')
    .select('account_id, page_id')
    .eq('fb_user_id', fbUserId)
  if (error && !isMissingSchema(error)) console.error('[messenger] deletion lookup failed:', error.message)
  const rows = (data ?? []) as { account_id: string; page_id: string }[]

  if (rows.length === 0 && reason === 'deletion_request') {
    // Already disconnected: an earlier slower purge is replaced by an
    // immediate one, under the same account.
    const { data: previous } = await db
      .from('meta_data_deletions')
      .select('account_id, platform_user_id')
      .eq('platform', 'messenger')
      .eq('status', 'scheduled')
      .contains('details', { fb_user_id: fbUserId })
    let firstPrevious: string | null = null
    for (const p of previous ?? []) {
      if (!p.account_id) continue
      await db
        .from('meta_data_deletions')
        .update({ status: 'cancelled', details: { note: 'superseded_by_deletion_request', fb_user_id: fbUserId } })
        .eq('account_id', p.account_id as string)
        .eq('platform', 'messenger')
        .eq('status', 'scheduled')
      const code = await fileMessengerDeletion(db, { accountId: p.account_id as string, platformUserId: p.platform_user_id as string, reason })
      firstPrevious = firstPrevious ?? code
    }
    if (firstPrevious) return { code: firstPrevious, accounts: (previous ?? []).length }
    return { code: await fileMessengerDeletion(db, { accountId: null, platformUserId: fbUserId, reason }), accounts: 0 }
  }

  let first: string | null = null
  for (const row of rows) {
    if (reason === 'deletion_request') {
      await db
        .from('meta_data_deletions')
        .update({ status: 'cancelled', details: { note: 'superseded_by_deletion_request' } })
        .eq('account_id', row.account_id)
        .eq('platform', 'messenger')
        .eq('status', 'scheduled')
    }
    const code = await fileMessengerDeletion(db, { accountId: row.account_id, platformUserId: row.page_id, reason })
    if (code) await tagFacebookUser(db, code, fbUserId)
    first = first ?? code
  }
  if (rows.length === 0) first = await fileMessengerDeletion(db, { accountId: null, platformUserId: fbUserId, reason })
  return { code: first, accounts: rows.length }
}

/** Remembers which Facebook user a scheduled purge came from (for a later deletion request). */
export async function tagFacebookUser(db: SupabaseClient, code: string, fbUserId: string | null): Promise<void> {
  if (!fbUserId) return
  await db.from('meta_data_deletions').update({ details: { fb_user_id: fbUserId } }).eq('confirmation_code', code).eq('status', 'scheduled')
}

/** Reconnecting the same Page keeps its history: drop the pending purge. */
export async function cancelScheduledMessengerPurge(db: SupabaseClient, accountId: string, pageId: string): Promise<void> {
  const { error } = await db
    .from('meta_data_deletions')
    .update({ status: 'cancelled', details: { note: 'reconnected' } })
    .eq('account_id', accountId)
    .eq('platform', 'messenger')
    .eq('platform_user_id', pageId)
    .in('reason', ['deauthorized', 'disconnected'])
    .eq('status', 'scheduled')
  if (error && !isMissingSchema(error)) console.error('[messenger] cancelling the purge failed:', error.message)
}

function ignoreMissing(label: string, error: { code?: string; message?: string } | null) {
  if (error && !isMissingSchema(error)) throw new Error(`${label}: ${error.message ?? error.code}`)
}

export interface MessengerPurgeCounts {
  conversations: number
  files: number
  /** Facebook Page comments and posts logged by the keyword rules (086). */
  comments: number
  posts: number
  contactsDeleted: number
  contactsCleared: number
}

/** Deletes everything this account received from Messenger. Throws on a real failure. */
export async function purgeMessengerData(db: SupabaseClient, accountId: string): Promise<MessengerPurgeCounts> {
  const counts: MessengerPurgeCounts = { conversations: 0, files: 0, comments: 0, posts: 0, contactsDeleted: 0, contactsCleared: 0 }

  for (;;) {
    const { data, error } = await db
      .from('conversations')
      .select('id')
      .eq('account_id', accountId)
      .eq('channel', 'messenger')
      .limit(BATCH)
    ignoreMissing('conversations', error)
    const ids = (data ?? []).map((r) => r.id as string)
    if (ids.length === 0) break

    const { data: media, error: mediaErr } = await db
      .from('messages')
      .select('media_url')
      .in('conversation_id', ids)
      .not('media_url', 'is', null)
    ignoreMissing('messages', mediaErr)
    const paths = [...new Set((media ?? []).map((m) => storagePathFromPublicUrl(m.media_url as string)).filter((p): p is string => !!p))]
    for (let i = 0; i < paths.length; i += 100) {
      const { error: rmErr } = await db.storage.from('chat-media').remove(paths.slice(i, i + 100))
      if (rmErr) console.error('[messenger] deleting files failed:', rmErr.message)
      else counts.files += paths.slice(i, i + 100).length
    }

    ignoreMissing('deals', (await db.from('deals').update({ conversation_id: null }).in('conversation_id', ids)).error)
    const { error: delErr } = await db.from('conversations').delete().in('id', ids)
    ignoreMissing('delete conversations', delErr)
    if (delErr) break
    counts.conversations += ids.length
  }

  // Facebook Page comments and posts (086): what people wrote under the
  // Page's posts, with their names.
  const { deleteChannelRows } = await import('@/lib/instagram/data-deletion')
  counts.comments = await deleteChannelRows(db, 'instagram_comments', accountId, 'facebook')
  counts.posts = await deleteChannelRows(db, 'instagram_posts', accountId, 'facebook')

  // Contacts that came from Messenger: deleted unless the business also
  // reaches them another way (phone, email, Instagram, bookings, chats).
  for (;;) {
    const { data, error } = await db
      .from('contacts')
      .select('id, phone, email, instagram_id')
      .eq('account_id', accountId)
      .not('messenger_id', 'is', null)
      .limit(BATCH)
    if (error && isMissingSchema(error)) break
    ignoreMissing('contacts', error)
    const rows = data ?? []
    if (rows.length === 0) break
    const ids = rows.map((r) => r.id as string)
    const [{ data: booked }, { data: otherChats }] = await Promise.all([
      db.from('bookings').select('contact_id').in('contact_id', ids),
      db.from('conversations').select('contact_id').in('contact_id', ids),
    ])
    const keep = new Set([...(booked ?? []), ...(otherChats ?? [])].map((r) => r.contact_id as string))
    const toDelete: string[] = []
    const toClear: string[] = []
    for (const r of rows) {
      const reachable =
        !!(r.phone as string | null)?.trim() || !!(r.email as string | null)?.trim() || !!(r.instagram_id as string | null)
      if (reachable || keep.has(r.id as string)) toClear.push(r.id as string)
      else toDelete.push(r.id as string)
    }
    if (toDelete.length) {
      ignoreMissing('delete contacts', (await db.from('contacts').delete().in('id', toDelete)).error)
      counts.contactsDeleted += toDelete.length
    }
    if (toClear.length) {
      ignoreMissing('clear contacts', (await db.from('contacts').update({ messenger_id: null }).in('id', toClear)).error)
      counts.contactsCleared += toClear.length
    }
  }
  return counts
}
