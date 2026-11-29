// ============================================================
// WhatsApp Coexistence webhooks (number onboarded from the WhatsApp
// Business app through Embedded Signup; developers.facebook.com →
// WhatsApp → Embedded Signup → "Onboard WhatsApp Business app users").
//
// The same number keeps working on the owner's phone, so Meta sends
// three extra webhook fields on top of `messages`:
//   * smb_message_echoes — what the owner typed in the WhatsApp Business
//     app. Saved as an agent message, and the AI stops answering that
//     thread: a person already took it.
//   * smb_app_state_sync — the app's contact list (add/remove).
//   * history — up to 180 days of past chats, in chunks.
// Plus `account_update` for every WABA (PARTNER_REMOVED, …).
//
// Everything takes the db so tests run on the in-memory fake. History
// and contact imports never run flows, automations or the AI, and never
// bump the unread count.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { normalizePhone } from '@/lib/whatsapp/phone-utils'
import {
  findExistingContact,
  findExistingContactByWaUserId,
  isUniqueViolation,
  type ExistingContact,
} from '@/lib/contacts/dedupe'

export const COEXISTENCE_FIELDS = ['smb_message_echoes', 'smb_app_state_sync', 'history'] as const
export type CoexistenceField = (typeof COEXISTENCE_FIELDS)[number]

export function isCoexistenceField(field: string): field is CoexistenceField {
  return (COEXISTENCE_FIELDS as readonly string[]).includes(field)
}

/** Meta's code when the business declined sharing the chat history. */
export const HISTORY_DECLINED_CODE = 2593109

export interface CoexistenceConfig {
  account_id: string
  user_id: string
  phone_number_id: string
}

/** A message as it appears in echoes and history (same shape as inbound). */
export interface CoexMessage {
  id: string
  from?: string
  from_user_id?: string
  to?: string
  to_user_id?: string
  timestamp: string
  type: string
  text?: { body?: string }
  image?: { id?: string; caption?: string; mime_type?: string }
  video?: { id?: string; caption?: string; mime_type?: string }
  document?: { id?: string; caption?: string; filename?: string; mime_type?: string }
  audio?: { id?: string; mime_type?: string }
  sticker?: { id?: string; mime_type?: string }
  location?: { latitude?: number; longitude?: number; name?: string; address?: string }
  history_context?: { status?: string }
  [key: string]: unknown
}

export interface ParsedContent {
  contentType: string
  contentText: string | null
  mediaUrl: string | null
  mediaType: string | null
}

const ALLOWED_CONTENT_TYPES = new Set(['text', 'image', 'document', 'audio', 'video', 'location'])

const MEDIA_LABEL: Record<string, string> = {
  image: '📷 Imagen',
  video: '🎬 Video',
  audio: '🎤 Audio',
  document: '📄 Documento',
  sticker: 'Sticker',
}

/**
 * Text-only rendering, used for history (media isn't downloaded in bulk)
 * and as the echo fallback when the media can't be fetched.
 */
export function describeCoexMessage(m: CoexMessage): ParsedContent {
  const plain = (text: string | null): ParsedContent => ({
    contentType: 'text',
    contentText: text,
    mediaUrl: null,
    mediaType: null,
  })
  if (m.type === 'text') return plain(m.text?.body?.trim() || null)
  if (m.type === 'media_placeholder') return plain('[Archivo de la app WhatsApp Business no importado]')
  if (m.type === 'location' && m.location) {
    const where = [m.location.name, m.location.address].filter(Boolean).join(' · ')
    return plain(`📍 ${where || `${m.location.latitude ?? ''}, ${m.location.longitude ?? ''}`}`)
  }
  const media = m[m.type] as { caption?: string; filename?: string } | undefined
  if (MEDIA_LABEL[m.type]) {
    const extra = media?.caption?.trim() || media?.filename?.trim() || ''
    return plain(extra ? `${MEDIA_LABEL[m.type]}: ${extra}` : MEDIA_LABEL[m.type])
  }
  return plain(`[${m.type}]`)
}

function isoFromSeconds(ts: string | number | undefined): string {
  const n = typeof ts === 'number' ? ts : parseInt(String(ts ?? ''), 10)
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : new Date().toISOString()
}

// ------------------------------------------------------------
// Contacts and conversations (same lookups as the inbound webhook, so an
// echo or a history chunk lands in the very thread inbound messages use)
// ------------------------------------------------------------

async function resolveContact(
  db: SupabaseClient,
  config: CoexistenceConfig,
  identity: { phone: string; waUserId: string | null; name: string | null },
): Promise<ExistingContact | null> {
  const { phone, waUserId, name } = identity
  if (!phone && !waUserId) return null
  const existing = waUserId
    ? ((await findExistingContactByWaUserId(db, config.account_id, waUserId)) ??
      (phone ? await findExistingContact(db, config.account_id, phone) : null))
    : await findExistingContact(db, config.account_id, phone)
  if (existing) {
    const updates: Record<string, unknown> = {}
    if (waUserId && !existing.whatsapp_user_id) updates.whatsapp_user_id = waUserId
    if (phone && !existing.phone) updates.phone = phone
    // Only replace a placeholder name (the number itself); a name the team
    // typed always wins over the phone's address book.
    const current = (existing.name ?? '').trim()
    if (name && (!current || normalizePhone(current) === normalizePhone(existing.phone || phone))) {
      updates.name = name
    }
    if (Object.keys(updates).length > 0) {
      updates.updated_at = new Date().toISOString()
      await db.from('contacts').update(updates).eq('id', existing.id).eq('account_id', config.account_id)
    }
    return existing
  }
  const { data, error } = await db
    .from('contacts')
    .insert({
      account_id: config.account_id,
      user_id: config.user_id,
      phone,
      whatsapp_user_id: waUserId,
      name: name || phone || waUserId || 'Unknown',
    })
    .select()
    .single()
  if (error) {
    if (isUniqueViolation(error)) {
      return waUserId
        ? findExistingContactByWaUserId(db, config.account_id, waUserId)
        : findExistingContact(db, config.account_id, phone)
    }
    console.error('[whatsapp/coex] creating a contact failed:', error.code)
    return null
  }
  return data as ExistingContact
}

interface ConversationRow {
  id: string
  last_message_at?: string | null
  ai_autoreply_disabled?: boolean | null
}

async function resolveConversation(
  db: SupabaseClient,
  config: CoexistenceConfig,
  contactId: string,
): Promise<ConversationRow | null> {
  const find = async () => {
    const { data } = await db
      .from('conversations')
      .select('*')
      .eq('account_id', config.account_id)
      .eq('contact_id', contactId)
      .order('created_at', { ascending: true })
      .limit(1)
    return (data?.[0] as ConversationRow | undefined) ?? null
  }
  const existing = await find()
  if (existing) return existing
  const { data, error } = await db
    .from('conversations')
    .insert({ account_id: config.account_id, user_id: config.user_id, contact_id: contactId })
    .select()
    .single()
  if (error) {
    if (isUniqueViolation(error)) return find()
    console.error('[whatsapp/coex] creating a conversation failed:', error.code)
    return null
  }
  return data as ConversationRow
}

// ------------------------------------------------------------
// smb_message_echoes
// ------------------------------------------------------------

export interface EchoDeps {
  /** Downloads/mirrors media like the inbound path; text fallback when absent or failing. */
  parseContent?: (m: CoexMessage) => Promise<ParsedContent | null>
}

export type EchoOutcome = 'saved' | 'ours' | 'duplicate' | 'no_contact' | 'failed'

/**
 * The owner replied from the WhatsApp Business app. Saved as an agent
 * message, and the AI is switched off on the thread so it never talks
 * over a person. Messages we sent through the Cloud API are skipped.
 */
export async function handleMessageEcho(
  db: SupabaseClient,
  config: CoexistenceConfig,
  echo: CoexMessage,
  deps: EchoDeps = {},
): Promise<EchoOutcome> {
  if (!echo?.id) return 'failed'
  const { data: known } = await db.from('messages').select('id').eq('message_id', echo.id).limit(1)
  if (known && known.length > 0) return 'ours'

  const contact = await resolveContact(db, config, {
    phone: normalizePhone(echo.to ?? ''),
    waUserId: echo.to_user_id || null,
    name: null,
  })
  if (!contact) return 'no_contact'
  const conversation = await resolveConversation(db, config, contact.id)
  if (!conversation) return 'failed'

  let content: ParsedContent | null = null
  if (deps.parseContent && echo.type !== 'text') {
    try {
      content = await deps.parseContent(echo)
    } catch {
      content = null
    }
  }
  content ??= describeCoexMessage(echo)
  const contentType = ALLOWED_CONTENT_TYPES.has(content.contentType) ? content.contentType : 'text'
  const createdAt = isoFromSeconds(echo.timestamp)

  const { data: inserted, error } = await db
    .from('messages')
    .upsert(
      {
        conversation_id: conversation.id,
        sender_type: 'agent',
        content_type: contentType,
        content_text: content.contentText,
        media_url: content.mediaUrl,
        media_type: content.mediaType,
        message_id: echo.id,
        status: 'sent',
        created_at: createdAt,
      },
      { onConflict: 'conversation_id,message_id', ignoreDuplicates: true },
    )
    .select('id')
  if (error) {
    console.error('[whatsapp/coex] saving an app reply failed:', error.code)
    return 'failed'
  }
  if (!inserted || inserted.length === 0) return 'duplicate'

  const now = new Date().toISOString()
  await db
    .from('conversations')
    .update({
      last_message_text: content.contentText || `[${contentType}]`,
      last_message_at: createdAt,
      updated_at: now,
      // A person answered from the phone: the AI must not reply on top.
      ai_autoreply_disabled: true,
    })
    .eq('id', conversation.id)
    .eq('account_id', config.account_id)
  return 'saved'
}

// ------------------------------------------------------------
// smb_app_state_sync (contacts)
// ------------------------------------------------------------

export interface StateSyncItem {
  type?: string
  action?: string
  contact?: { full_name?: string; first_name?: string; phone_number?: string; user_id?: string }
}

/** Adds the app's contacts. A "remove" never deletes a CRM contact. */
export async function handleStateSync(
  db: SupabaseClient,
  config: CoexistenceConfig,
  items: StateSyncItem[],
): Promise<{ upserted: number; skipped: number }> {
  let upserted = 0
  let skipped = 0
  for (const item of items ?? []) {
    if (item?.type !== 'contact' || item.action === 'remove' || !item.contact) {
      skipped++
      continue
    }
    const c = item.contact
    const contact = await resolveContact(db, config, {
      phone: normalizePhone(c.phone_number ?? ''),
      waUserId: c.user_id || null,
      name: c.full_name?.trim() || c.first_name?.trim() || null,
    })
    if (contact) upserted++
    else skipped++
  }
  return { upserted, skipped }
}

// ------------------------------------------------------------
// history
// ------------------------------------------------------------

export interface HistoryChunk {
  metadata?: { phase?: number; chunk_order?: number; progress?: number }
  threads?: Array<{
    id?: string
    context?: { wa_id?: string; user_id?: string }
    messages?: CoexMessage[]
  }>
  errors?: Array<{ code?: number; title?: string; message?: string }>
}

const HISTORY_STATUS: Record<string, string> = {
  read: 'read',
  played: 'read',
  delivered: 'delivered',
  sent: 'sent',
  error: 'failed',
  failed: 'failed',
}

async function setConfigColumns(db: SupabaseClient, config: CoexistenceConfig, patch: Record<string, unknown>) {
  const { error } = await db
    .from('whatsapp_config')
    .update(patch)
    .eq('account_id', config.account_id)
    .eq('phone_number_id', config.phone_number_id)
  if (error && error.code !== '42703' && error.code !== 'PGRST204') {
    console.error('[whatsapp/coex] updating the connection failed:', error.code)
  }
}

/**
 * Imports one history chunk. `businessPhone` (value.metadata
 * .display_phone_number) tells the owner's messages from the customer's.
 * Idempotent: the (conversation_id, message_id) unique index drops
 * replays and chunks Meta sends twice.
 */
export async function handleHistory(
  db: SupabaseClient,
  config: CoexistenceConfig,
  businessPhone: string,
  chunks: HistoryChunk[],
): Promise<{ imported: number; threads: number; declined: boolean; done: boolean }> {
  const business = normalizePhone(businessPhone)
  let imported = 0
  let threads = 0
  let declined = false
  let done = false

  for (const chunk of chunks ?? []) {
    if (chunk?.errors?.some((e) => e?.code === HISTORY_DECLINED_CODE)) {
      declined = true
      continue
    }
    const meta = chunk?.metadata
    if (meta && (meta.progress ?? 0) >= 100 && (meta.phase ?? 0) >= 2) done = true

    for (const thread of chunk?.threads ?? []) {
      const messages = (thread?.messages ?? []).filter((m) => m?.id)
      const phone = normalizePhone(thread?.context?.wa_id ?? thread?.id ?? '')
      const waUserId = thread?.context?.user_id || null
      if (messages.length === 0) continue
      const contact = await resolveContact(db, config, { phone, waUserId, name: null })
      if (!contact) continue
      const conversation = await resolveConversation(db, config, contact.id)
      if (!conversation) continue
      threads++

      const rows = messages.map((m) => {
        const fromBusiness = !!business && normalizePhone(m.from ?? '') === business
        const content = describeCoexMessage(m)
        const status = HISTORY_STATUS[m.history_context?.status?.toLowerCase() ?? '']
        return {
          conversation_id: conversation.id,
          sender_type: fromBusiness ? 'agent' : 'customer',
          content_type: 'text',
          content_text: content.contentText,
          message_id: m.id,
          status: fromBusiness ? (status ?? 'sent') : 'delivered',
          created_at: isoFromSeconds(m.timestamp),
        }
      })
      const { data: inserted, error } = await db
        .from('messages')
        .upsert(rows, { onConflict: 'conversation_id,message_id', ignoreDuplicates: true })
        .select('id')
      if (error) {
        console.error('[whatsapp/coex] importing history failed:', error.code)
        continue
      }
      imported += inserted?.length ?? 0

      // Move the thread's preview forward only when the history is newer
      // than what the inbox already shows.
      const newest = rows.reduce((a, b) => (a.created_at > b.created_at ? a : b))
      const shown = conversation.last_message_at ?? ''
      if (!shown || newest.created_at > shown) {
        await db
          .from('conversations')
          .update({ last_message_text: newest.content_text, last_message_at: newest.created_at })
          .eq('id', conversation.id)
          .eq('account_id', config.account_id)
      }
    }
  }

  if (declined) await setConfigColumns(db, config, { history_sync_status: 'declined' })
  else if (done) await setConfigColumns(db, config, { history_sync_status: 'done' })
  return { imported, threads, declined, done }
}

// ------------------------------------------------------------
// account_update
// ------------------------------------------------------------

export const OFFBOARD_EVENTS = new Set(['PARTNER_REMOVED', 'ACCOUNT_OFFBOARDED', 'ACCOUNT_DELETED'])

export interface AccountUpdateValue {
  event?: string
  phone_number?: string
  waba_info?: { waba_id?: string; owner_business_id?: string }
}

/**
 * Records the WABA's last account event. When the client removed us
 * (PARTNER_REMOVED / ACCOUNT_OFFBOARDED) an Embedded-Signup connection is
 * marked disconnected; manual and direct rows (the platform's own number)
 * are never switched off automatically, and nothing is reconnected
 * automatically either — the owner presses "Conectar WhatsApp" again.
 */
export async function handleAccountUpdate(
  db: SupabaseClient,
  entryId: string,
  value: AccountUpdateValue,
): Promise<{ event: string | null; disconnected: number }> {
  const event = typeof value?.event === 'string' ? value.event : null
  const wabaId = value?.waba_info?.waba_id || entryId
  if (!event || !wabaId) return { event, disconnected: 0 }
  const now = new Date().toISOString()

  const { error } = await db
    .from('whatsapp_config')
    .update({ account_event: event, account_event_at: now })
    .eq('waba_id', wabaId)
  if (error) {
    // Before migration 087 there is nowhere to record it, and without
    // connection_mode we can't tell a client's row from the own number.
    if (error.code !== '42703' && error.code !== 'PGRST204') {
      console.error('[whatsapp/coex] account_update failed:', error.code)
    }
    return { event, disconnected: 0 }
  }
  if (!OFFBOARD_EVENTS.has(event)) return { event, disconnected: 0 }

  const { data } = await db
    .from('whatsapp_config')
    .update({ status: 'disconnected', updated_at: now })
    .eq('waba_id', wabaId)
    .eq('connection_mode', 'embedded')
    .select('id')
  return { event, disconnected: data?.length ?? 0 }
}
