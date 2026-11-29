// ============================================================
// Deleting the data received from Instagram (migration 084).
//
// Meta calls two URLs set in the app dashboard (Instagram → API setup
// with Instagram login → Business login settings):
//   Deauthorize callback:   <base>/api/instagram/deauthorize
//   Data deletion request:  <base>/api/instagram/data-deletion
// Both POST a `signed_request` signed with the app secret. The status
// page Meta links people to is <base>/data-deletion?code=<code>.
//
// What the privacy policy (website/privacidad.html §5) promises, and
// this file does: the token goes at once; conversations, messages and
// their files, comments, posts and link events from Instagram go
// within 30 days of a disconnect (unless the same account reconnects
// first), and right away on a deletion request. Contacts that only
// exist because of Instagram are deleted; contacts the business also
// reaches by phone or email, or that have bookings, only lose their
// Instagram id and username.
// ============================================================

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { messengerConnectedPage, purgeMessengerData } from '@/lib/messenger/data-deletion'

export const DISCONNECT_PURGE_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000
const BATCH = 200

export type DeletionReason = 'deletion_request' | 'deauthorized' | 'disconnected'
export type DeletionStatus = 'scheduled' | 'completed' | 'cancelled' | 'failed'

/** Postgres/PostgREST "relation/column does not exist": migration 084 not run yet. */
export function isMissingSchema(error: { code?: string } | null | undefined): boolean {
  return error?.code === '42P01' || error?.code === 'PGRST205' || error?.code === '42703' || error?.code === 'PGRST204'
}

function base64UrlDecode(input: string): Buffer {
  return Buffer.from(input.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
}

/**
 * Verifies Meta's `signed_request` (`<sig>.<payload>`, HMAC-SHA256 of the
 * payload with the app secret) and returns the user id it carries. Any of
 * `secrets` may have signed it; each callback passes only its own app's.
 */
export function parseSignedRequest(
  signedRequest: string | null | undefined,
  secrets: Array<string | null | undefined>,
): { userId: string; issuedAt: number | null } | null {
  if (!signedRequest) return null
  const [sig, payload] = signedRequest.split('.', 2)
  if (!sig || !payload) return null
  const given = base64UrlDecode(sig)
  const valid = secrets.some((secret) => {
    if (!secret) return false
    const expected = createHmac('sha256', secret).update(payload).digest()
    return expected.length === given.length && timingSafeEqual(expected, given)
  })
  if (!valid) return null
  let data: Record<string, unknown>
  try {
    data = JSON.parse(base64UrlDecode(payload).toString('utf8'))
  } catch {
    return null
  }
  if (typeof data.algorithm === 'string' && data.algorithm.toUpperCase() !== 'HMAC-SHA256') return null
  const userId = data.user_id
  if (typeof userId !== 'string' && typeof userId !== 'number') return null
  return { userId: String(userId), issuedAt: typeof data.issued_at === 'number' ? data.issued_at : null }
}

/**
 * Instagram API with Instagram Login signs its deauthorize and data
 * deletion callbacks with the Instagram app secret only. The Meta app
 * secret is NOT accepted here, so a Facebook Login signed_request can't
 * trigger an Instagram purge (Facebook's callbacks live in /api/facebook).
 */
export function instagramSigningSecrets(): string[] {
  const secret = process.env.INSTAGRAM_APP_SECRET?.trim()
  return secret ? [secret] : []
}

/** Short code people can read out ("IGD-7F3K9QX2M4"; Messenger's start with FBD-). */
export function newConfirmationCode(prefix: 'IGD' | 'FBD' = 'IGD'): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const bytes = randomBytes(10)
  let out = ''
  for (const b of bytes) out += alphabet[b % alphabet.length]
  return `${prefix}-${out}`
}

/** `chat-media` object path of a public Supabase Storage URL, else null. */
export function storagePathFromPublicUrl(url: string | null | undefined, bucket = 'chat-media'): string | null {
  if (!url) return null
  const marker = `/storage/v1/object/public/${bucket}/`
  const at = url.indexOf(marker)
  if (at < 0) return null
  const path = url.slice(at + marker.length).split('?')[0]
  try {
    return path ? decodeURIComponent(path) : null
  } catch {
    return null
  }
}

interface ConnectionMatch {
  accountId: string
  igUserId: string
}

/** The connection Meta's user id belongs to (app-scoped or professional id). */
export async function findConnectionForMetaUser(db: SupabaseClient, userId: string): Promise<ConnectionMatch | null> {
  const byApp = await db
    .from('instagram_connections')
    .select('account_id, ig_user_id')
    .eq('app_user_id', userId)
    .maybeSingle()
  if (byApp.data) return { accountId: byApp.data.account_id as string, igUserId: byApp.data.ig_user_id as string }
  if (byApp.error && !isMissingSchema(byApp.error)) console.error('[instagram] deletion lookup failed:', byApp.error.message)
  const byIg = await db
    .from('instagram_connections')
    .select('account_id, ig_user_id')
    .eq('ig_user_id', userId)
    .maybeSingle()
  if (byIg.data) return { accountId: byIg.data.account_id as string, igUserId: byIg.data.ig_user_id as string }
  if (byIg.error && !isMissingSchema(byIg.error)) console.error('[instagram] deletion lookup failed:', byIg.error.message)
  return null
}

/** The account a past deletion of this Meta user was filed under (already disconnected). */
async function previousAccountForMetaUser(db: SupabaseClient, userId: string): Promise<string | null> {
  const { data } = await db
    .from('meta_data_deletions')
    .select('account_id')
    .eq('platform_user_id', userId)
    .not('account_id', 'is', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  return (data?.account_id as string | undefined) ?? null
}

export type DeletionPlatform = 'instagram' | 'messenger'

export interface DeletionRecord {
  confirmationCode: string
  /** Missing = instagram (rows before Messenger existed). */
  platform?: DeletionPlatform
  status: DeletionStatus
  reason: DeletionReason
  createdAt: string
  purgeAfter: string
  completedAt: string | null
}

/**
 * Files a deletion and deletes the token right away. `purgeNow` (Meta's
 * deletion request) runs the purge immediately; otherwise it waits
 * DISCONNECT_PURGE_DAYS. Returns the confirmation code, or null when
 * migration 084 hasn't run (the token is still deleted).
 */
export async function fileInstagramDeletion(
  db: SupabaseClient,
  opts: { accountId: string | null; platformUserId: string; reason: DeletionReason; now?: Date },
): Promise<string | null> {
  const now = opts.now ?? new Date()
  if (opts.accountId) {
    const { error } = await db.from('instagram_connections').delete().eq('account_id', opts.accountId)
    if (error && !isMissingSchema(error)) console.error('[instagram] deleting the token failed:', error.message)
  }
  const immediate = opts.reason === 'deletion_request'
  const code = newConfirmationCode()
  const { error } = await db.from('meta_data_deletions').insert({
    confirmation_code: code,
    platform: 'instagram',
    platform_user_id: opts.platformUserId,
    account_id: opts.accountId,
    reason: opts.reason,
    status: opts.accountId ? 'scheduled' : 'completed',
    purge_after: new Date(now.getTime() + (immediate ? 0 : DISCONNECT_PURGE_DAYS * DAY_MS)).toISOString(),
    completed_at: opts.accountId ? null : now.toISOString(),
    details: opts.accountId ? null : { note: 'no_data' },
  })
  if (error) {
    if (isMissingSchema(error)) {
      console.warn('[instagram] meta_data_deletions missing (migration 084); deletion not queued')
      return null
    }
    console.error('[instagram] filing the deletion failed:', error.message)
    return null
  }
  return code
}

/** Meta's callbacks: resolve the account (connected now, or filed before) and file it. */
export async function fileDeletionForMetaUser(
  db: SupabaseClient,
  userId: string,
  reason: 'deletion_request' | 'deauthorized',
): Promise<{ code: string | null; accountId: string | null }> {
  const conn = await findConnectionForMetaUser(db, userId)
  const accountId = conn?.accountId ?? (reason === 'deletion_request' ? await previousAccountForMetaUser(db, userId) : null)
  // A deletion request after a disconnect: the earlier, slower one is
  // superseded by this immediate one.
  if (accountId && reason === 'deletion_request') {
    await db
      .from('meta_data_deletions')
      .update({ status: 'cancelled', details: { note: 'superseded_by_deletion_request' } })
      .eq('account_id', accountId)
      .eq('status', 'scheduled')
  }
  const code = await fileInstagramDeletion(db, { accountId, platformUserId: conn?.igUserId ?? userId, reason })
  return { code, accountId }
}

/** Reconnecting the same Instagram account keeps its history: drop the pending purge. */
export async function cancelScheduledInstagramPurge(db: SupabaseClient, accountId: string, igUserId: string): Promise<void> {
  const { error } = await db
    .from('meta_data_deletions')
    .update({ status: 'cancelled', details: { note: 'reconnected' } })
    .eq('account_id', accountId)
    .eq('platform_user_id', igUserId)
    .in('reason', ['deauthorized', 'disconnected'])
    .eq('status', 'scheduled')
  if (error && !isMissingSchema(error)) console.error('[instagram] cancelling the purge failed:', error.message)
}

/**
 * Connecting a DIFFERENT Instagram account (or Facebook Page) than the one
 * this CRM account had: what came from the previous one is purged NOW,
 * before the new connection is saved. Rows carry no Instagram/Page id, so
 * otherwise the old posts and reels keep showing next to the new ones,
 * and the purge scheduled at disconnect (30 days) would later wipe the
 * new account's data too. Pending deletion requests also run now (they are
 * never undone by reconnecting). Reconnecting the same account keeps its
 * history. Throws when the purge fails, so the caller refuses to connect
 * instead of mixing both accounts' data.
 */
export async function purgeBeforeSwitchingAccount(
  db: SupabaseClient,
  opts: {
    platform: 'instagram' | 'messenger'
    accountId: string
    /** The Instagram user id / Page id being connected. */
    newId: string
    /** The id saved in the current connection row, if any. */
    previousId: string | null
    purge: (db: SupabaseClient, accountId: string) => Promise<unknown>
  },
): Promise<boolean> {
  const { platform, accountId, newId, previousId } = opts
  const pending = await db
    .from('meta_data_deletions')
    .select('id, platform_user_id, reason')
    .eq('account_id', accountId)
    .eq('platform', platform)
    .eq('status', 'scheduled')
  if (pending.error && !isMissingSchema(pending.error)) {
    throw new Error(`meta_data_deletions: ${pending.error.message ?? pending.error.code}`)
  }
  const due = (pending.data ?? []).filter((r) => r.platform_user_id !== newId || r.reason === 'deletion_request')
  const switching = !!previousId && previousId !== newId
  if (!switching && due.length === 0) return false

  const counts = await opts.purge(db, accountId)
  if (due.length) {
    await db
      .from('meta_data_deletions')
      .update({
        status: 'completed',
        completed_at: new Date().toISOString(),
        details: { ...(counts as Record<string, unknown>), note: 'other_account_connected' },
      })
      .in('id', due.map((r) => r.id as string))
  }
  return true
}

export async function loadDeletionStatus(db: SupabaseClient, code: string): Promise<DeletionRecord | null> {
  const { data, error } = await db
    .from('meta_data_deletions')
    .select('confirmation_code, platform, status, reason, created_at, purge_after, completed_at')
    .eq('confirmation_code', code)
    .maybeSingle()
  if (error || !data) return null
  return {
    confirmationCode: data.confirmation_code as string,
    platform: data.platform === 'messenger' ? 'messenger' : 'instagram',
    status: data.status as DeletionStatus,
    reason: data.reason as DeletionReason,
    createdAt: data.created_at as string,
    purgeAfter: data.purge_after as string,
    completedAt: (data.completed_at as string | null) ?? null,
  }
}

function ignoreMissing(label: string, error: { code?: string; message?: string } | null) {
  if (error && !isMissingSchema(error)) throw new Error(`${label}: ${error.message ?? error.code}`)
}

/**
 * Deletes one network's rows of the shared comment/post tables. Before
 * migration 086 there is no `channel` column and every row is Instagram's,
 * so 'instagram' deletes them all and 'facebook' has nothing to delete.
 */
export async function deleteChannelRows(
  db: SupabaseClient,
  table: 'instagram_comments' | 'instagram_posts',
  accountId: string,
  channel: 'instagram' | 'facebook',
): Promise<number> {
  const scoped = await db.from(table).delete({ count: 'exact' }).eq('account_id', accountId).eq('channel', channel)
  if (!scoped.error) return scoped.count ?? 0
  if (!isMissingSchema(scoped.error)) throw new Error(`${table}: ${scoped.error.message ?? scoped.error.code}`)
  if (channel === 'facebook') return 0
  const all = await db.from(table).delete({ count: 'exact' }).eq('account_id', accountId)
  ignoreMissing(table, all.error)
  return all.count ?? 0
}

export interface PurgeCounts {
  conversations: number
  files: number
  comments: number
  posts: number
  linkEvents: number
  contactsDeleted: number
  contactsCleared: number
}

/** Deletes everything this account received from Instagram. Throws on a real failure. */
export async function purgeInstagramData(db: SupabaseClient, accountId: string): Promise<PurgeCounts> {
  const counts: PurgeCounts = { conversations: 0, files: 0, comments: 0, posts: 0, linkEvents: 0, contactsDeleted: 0, contactsCleared: 0 }

  // Conversations (messages cascade). Deals point at them with no ON
  // DELETE action, so they are unlinked first; the deal itself stays.
  for (;;) {
    const { data, error } = await db
      .from('conversations')
      .select('id')
      .eq('account_id', accountId)
      .eq('channel', 'instagram')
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
      if (rmErr) console.error('[instagram] deleting files failed:', rmErr.message)
      else counts.files += paths.slice(i, i + 100).length
    }

    ignoreMissing('deals', (await db.from('deals').update({ conversation_id: null }).in('conversation_id', ids)).error)
    const { error: delErr } = await db.from('conversations').delete().in('id', ids)
    ignoreMissing('delete conversations', delErr)
    if (delErr) break
    counts.conversations += ids.length
  }

  // Only Instagram's rows: the same tables hold Facebook Page comments and
  // posts since migration 086 (purged with Messenger's data instead).
  counts.comments = await deleteChannelRows(db, 'instagram_comments', accountId, 'instagram')
  counts.posts = await deleteChannelRows(db, 'instagram_posts', accountId, 'instagram')
  const events = await db.from('instagram_link_events').delete({ count: 'exact' }).eq('account_id', accountId)
  ignoreMissing('instagram_link_events', events.error)
  counts.linkEvents = events.count ?? 0

  // Contacts that came from Instagram.
  for (;;) {
    const { data, error } = await db
      .from('contacts')
      .select('id, phone, email')
      .eq('account_id', accountId)
      .not('instagram_id', 'is', null)
      .limit(BATCH)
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
      const reachable = !!(r.phone as string | null)?.trim() || !!(r.email as string | null)?.trim()
      if (reachable || keep.has(r.id as string)) toClear.push(r.id as string)
      else toDelete.push(r.id as string)
    }
    if (toDelete.length) {
      ignoreMissing('delete contacts', (await db.from('contacts').delete().in('id', toDelete)).error)
      counts.contactsDeleted += toDelete.length
    }
    if (toClear.length) {
      ignoreMissing(
        'clear contacts',
        (await db.from('contacts').update({ instagram_id: null, instagram_username: null }).in('id', toClear)).error,
      )
      counts.contactsCleared += toClear.length
    }
  }
  return counts
}

/** Runs the purges that are due (scheduler, hourly). */
export async function purgeDueInstagramDeletions(db: SupabaseClient, now: Date = new Date()): Promise<number> {
  const { data, error } = await db
    .from('meta_data_deletions')
    .select('id, account_id, platform, platform_user_id, reason')
    .eq('status', 'scheduled')
    .lte('purge_after', now.toISOString())
    .limit(20)
  if (error) {
    if (!isMissingSchema(error)) console.error('[instagram] due deletions query failed:', error.message)
    return 0
  }
  let done = 0
  for (const row of data ?? []) {
    const accountId = row.account_id as string | null
    const messenger = row.platform === 'messenger'
    // Connected again to the same Instagram account (or Facebook Page):
    // the history stays. A deletion request is never undone by reconnecting.
    if (accountId && row.reason !== 'deletion_request') {
      let current: string | null = null
      if (messenger) {
        current = await messengerConnectedPage(db, accountId)
      } else {
        const { data: conn } = await db
          .from('instagram_connections')
          .select('ig_user_id')
          .eq('account_id', accountId)
          .maybeSingle()
        current = (conn?.ig_user_id as string | undefined) ?? null
      }
      if (current && current === row.platform_user_id) {
        await db.from('meta_data_deletions').update({ status: 'cancelled', details: { note: 'reconnected' } }).eq('id', row.id)
        continue
      }
    }
    try {
      const counts = accountId ? await (messenger ? purgeMessengerData(db, accountId) : purgeInstagramData(db, accountId)) : null
      await db
        .from('meta_data_deletions')
        .update({ status: 'completed', completed_at: new Date().toISOString(), details: counts ?? { note: 'no_data' } })
        .eq('id', row.id)
      done++
    } catch (err) {
      console.error(`[${messenger ? 'messenger' : 'instagram'}] purge failed for account ${accountId}:`, err instanceof Error ? err.message : err)
      await db
        .from('meta_data_deletions')
        .update({ details: { error: err instanceof Error ? err.message : String(err), at: new Date().toISOString() } })
        .eq('id', row.id)
    }
  }
  return done
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string)
}

function formatDate(iso: string, locale: 'es' | 'en'): string {
  return new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : 'en-US', {
    dateStyle: 'long',
    timeZone: 'America/Santo_Domingo',
  }).format(new Date(iso))
}

/** The public status page Meta links people to (Spanish, then English). */
export function deletionStatusHtml(record: DeletionRecord | null, code: string | null, opts: { owner: string; site: string }): string {
  const parts = (locale: 'es' | 'en') => {
    const es = locale === 'es'
    const source = record?.platform === 'messenger' ? 'Facebook Messenger' : 'Instagram'
    if (!record) {
      return code
        ? es ? `No encontramos ninguna solicitud con el código <b>${escapeHtml(code)}</b>.` : `We found no request with the code <b>${escapeHtml(code)}</b>.`
        : es ? 'Escribe el código de confirmación que te dio Meta en la dirección de esta página (?code=…).' : 'Add the confirmation code Meta gave you to this page’s address (?code=…).'
    }
    const received = formatDate(record.createdAt, locale)
    const lines = [
      `${es ? 'Código' : 'Code'}: <b>${escapeHtml(record.confirmationCode)}</b>`,
      `${es ? 'Recibida el' : 'Received on'} ${received}`,
    ]
    if (record.status === 'completed') {
      lines.push(es
        ? `<b>Completada</b> el ${formatDate(record.completedAt ?? record.createdAt, locale)}: eliminamos los datos recibidos de ${source}.`
        : `<b>Completed</b> on ${formatDate(record.completedAt ?? record.createdAt, locale)}: the data received from ${source} was deleted.`)
    } else if (record.status === 'cancelled') {
      lines.push(es
        ? `<b>Sin efecto</b>: la cuenta de ${source} se volvió a conectar o la reemplazó una solicitud de eliminación.`
        : `<b>Closed</b>: the ${source} account was connected again or a deletion request replaced it.`)
    } else {
      lines.push(es
        ? `<b>En proceso</b>. El token de acceso ya fue eliminado; el resto se elimina a más tardar el ${formatDate(record.purgeAfter, locale)}.`
        : `<b>In progress</b>. The access token is already deleted; the rest is deleted by ${formatDate(record.purgeAfter, locale)} at the latest.`)
    }
    return lines.join('<br>')
  }
  const site = escapeHtml(opts.site)
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Estado de eliminación de datos</title>
<style>body{margin:0;background:#F6F9FD;color:#0B1F45;font:16px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;padding:32px 16px}main{max-width:640px;margin:0 auto;background:#fff;border:1px solid #DCE5F1;border-radius:16px;padding:24px}h1{font-size:24px;margin:0 0 16px}h2{font-size:18px;margin:24px 0 8px}p{margin:0 0 12px}a{color:#1B5BFF}small{color:#5A6A88}</style></head>
<body><main><h1>Estado de eliminación de datos</h1><p>${parts('es')}</p>
<h2 lang="en">Data deletion status</h2><p lang="en">${parts('en')}</p>
<p><small>${escapeHtml(opts.owner)} · <a href="${site}/eliminacion-datos.html">Eliminación de datos</a> · <a href="${site}/en/data-deletion.html">Data deletion</a> · <a href="mailto:contacto@agentesinlimite.com">contacto@agentesinlimite.com</a></small></p></main></body></html>`
}
