import type { SupabaseClient } from '@supabase/supabase-js'
import { isUniqueViolation } from '@/lib/contacts/dedupe'
import { mirrorUrl } from '@/lib/instagram/contacts'
import { safeErrorSummary } from '@/lib/meta/log'
import { fetchMessengerUser } from './api'
import { MESSENGER_PLACEHOLDER_NAME } from './placeholder'
import type { MessengerConnection } from './connection'

// ============================================================
// Messenger contacts and conversations, by Page-scoped id (PSID). Used by
// the inbound webhook (inbound.ts) and by Page comment replies
// (comments.ts, module `facebook_comments`), whose private reply returns
// the commenter's PSID.
// ============================================================

/** Where a Messenger conversation came from: an ad, an m.me link or a Page comment (086). */
export interface ConversationSource {
  type: string
  id?: string | null
  title?: string | null
  url?: string | null
  ref?: string | null
  at: string
}

export interface ContactRow {
  id: string
  name: string | null
}

export async function findOrCreateContact(
  db: SupabaseClient,
  conn: MessengerConnection,
  psid: string,
): Promise<{ contact: ContactRow; created: boolean } | null> {
  const find = async () => {
    const { data, error } = await db
      .from('contacts')
      .select('id, name')
      .eq('account_id', conn.accountId)
      .eq('messenger_id', psid)
      .maybeSingle()
    if (error) console.error('[messenger] contact lookup failed:', error.code)
    return (data as ContactRow | null) ?? null
  }
  const existing = await find()
  if (existing) return { contact: existing, created: false }

  const profile = await fetchMessengerUser(conn.accessToken, psid)
  const avatar = profile?.profilePic ? await mirrorUrl(conn.accountId, `fb-avatar-${psid}`, profile.profilePic, null) : null
  const { data, error } = await db
    .from('contacts')
    .insert({
      account_id: conn.accountId,
      user_id: conn.connectedBy,
      phone: '',
      name: profile?.name || MESSENGER_PLACEHOLDER_NAME,
      messenger_id: psid,
      avatar_url: avatar,
    })
    .select('id, name')
    .single()
  if (error) {
    if (isUniqueViolation(error)) {
      const raced = await find()
      if (raced) return { contact: raced, created: false }
    }
    console.error('[messenger] creating the contact failed:', JSON.stringify(safeErrorSummary(error)))
    return null
  }
  return { contact: data as ContactRow, created: true }
}

export async function findOrCreateConversation(
  db: SupabaseClient,
  conn: MessengerConnection,
  contactId: string,
): Promise<{ conversation: { id: string; status: string | null }; created: boolean } | null> {
  const find = async () => {
    const { data } = await db
      .from('conversations')
      .select('id, status')
      .eq('account_id', conn.accountId)
      .eq('contact_id', contactId)
      .order('created_at', { ascending: true })
      .limit(1)
    return data?.[0] ?? null
  }
  const existing = await find()
  if (existing) return { conversation: existing, created: false }
  const { data, error } = await db
    .from('conversations')
    .insert({ account_id: conn.accountId, user_id: conn.connectedBy, contact_id: contactId, channel: 'messenger' })
    .select('id, status')
    .single()
  if (error) {
    if (isUniqueViolation(error)) {
      const raced = await find()
      if (raced) return { conversation: raced, created: false }
    }
    console.error('[messenger] creating the conversation failed:', JSON.stringify(safeErrorSummary(error)))
    return null
  }
  return { conversation: data, created: true }
}

export async function saveSource(db: SupabaseClient, conversationId: string, source: ConversationSource | null): Promise<void> {
  if (!source) return
  const { error } = await db.from('conversations').update({ source }).eq('id', conversationId)
  if (error && error.code !== '42703') console.error('[messenger] saving the source failed:', error.code)
}
