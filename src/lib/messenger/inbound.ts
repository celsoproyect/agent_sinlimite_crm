import type { SupabaseClient } from '@supabase/supabase-js'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { reopenClosedConversation } from '@/lib/conversations/reopen'
import { runAutomationsForTrigger } from '@/lib/automations/engine'
import { dispatchInboundToFlows } from '@/lib/flows/engine'
import { dispatchInboundToAiReply } from '@/lib/ai/auto-reply'
import { assignChatWithoutAi } from '@/lib/assignment/server'
import { isAiBookingSlotReply } from '@/lib/ai/providers/shared'
import { dispatchWebhookEvent } from '@/lib/webhooks/deliver'
import { accountModuleEnabled } from '@/lib/modules-server'
import { isUniqueViolation } from '@/lib/contacts/dedupe'
import { mirrorUrl } from '@/lib/instagram/contacts'
import { logMetaError, safeErrorSummary } from '@/lib/meta/log'
import { fetchMessengerUser } from './api'
import { MESSENGER_PLACEHOLDER_NAME } from './placeholder'
import { findMessengerConnectionByPage, type MessengerConnection } from './connection'
import { wasSentByUsOnMessenger } from './send'
import {
  describeMessengerEvent,
  isOwnAppEcho,
  messengerReferralSource,
  parseMessengerEntry,
  type MessengerEvent,
  type MessengerSource,
  type MessengerWebhookBody,
} from './webhook'

// ============================================================
// Inbound Messenger messages (module `messenger`, migration 085). Same
// pipeline as Instagram and WhatsApp: contact (by Page-scoped id) +
// conversation (channel 'messenger'), idempotent insert, unread bump,
// reopen, flows, automations, the AI agent and the public webhooks.
// Replies go out through the engine senders, which route to Messenger
// by the conversation's channel.
//
// Routing is by `entry.id` (the Page id): one Page belongs to one CRM
// account, so a webhook can only ever write into that account.
// Logs never carry message text: only ids, kinds and error codes.
// ============================================================


/** How long to wait before deciding an echo was typed in Meta Business Suite. */
const ECHO_SETTLE_MS = 4000

export async function processMessengerWebhook(body: MessengerWebhookBody): Promise<void> {
  if (body.object !== 'page') return
  const db = supabaseAdmin()
  const echoes: Promise<void>[] = []
  for (const entry of body.entry ?? []) {
    const events = parseMessengerEntry(entry)
    if (events.length === 0) continue
    const conn = await findMessengerConnectionByPage(db, entry.id)
    if (!conn) {
      console.warn('[messenger] webhook for an unconnected Page:', entry.id)
      continue
    }
    if (!(await accountModuleEnabled(db, conn.accountId, 'messenger'))) continue
    if (!conn.connectedBy) {
      const { data: account } = await db.from('accounts').select('owner_user_id').eq('id', conn.accountId).maybeSingle()
      conn.connectedBy = (account?.owner_user_id as string | undefined) ?? null
    }
    for (const event of events) {
      try {
        if (event.kind === 'echo') echoes.push(handleEcho(db, conn, event))
        else if (event.kind === 'read') await handleRead(db, conn, event)
        else if (event.kind === 'referral') await handleReferral(db, conn, event)
        else await handleCustomerEvent(db, conn, event)
      } catch (err) {
        logMetaError('messenger', `${event.kind} event failed`, err)
      }
    }
  }
  await Promise.all(echoes)
}

interface ContactRow {
  id: string
  name: string | null
}

async function findOrCreateContact(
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

async function findOrCreateConversation(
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

async function saveSource(db: SupabaseClient, conversationId: string, source: MessengerSource | null): Promise<void> {
  if (!source) return
  const { error } = await db.from('conversations').update({ source }).eq('id', conversationId)
  if (error && error.code !== '42703') console.error('[messenger] saving the source failed:', error.code)
}

async function handleCustomerEvent(
  db: SupabaseClient,
  conn: MessengerConnection,
  event: Extract<MessengerEvent, { kind: 'message' | 'postback' }>,
): Promise<void> {
  const { parts, source } = describeMessengerEvent(event)
  if (parts.length === 0) return

  const contactOutcome = await findOrCreateContact(db, conn, event.psid)
  if (!contactOutcome) return
  const contact = contactOutcome.contact
  const convResult = await findOrCreateConversation(db, conn, contact.id)
  if (!convResult) return
  const conversation = convResult.conversation

  if (convResult.created) {
    await dispatchWebhookEvent(db, conn.accountId, 'conversation.created', {
      conversation_id: conversation.id,
      contact_id: contact.id,
    })
  }

  let replyToInternalId: string | null = null
  if (event.kind === 'message' && event.replyToMid) {
    const { data } = await db
      .from('messages')
      .select('id')
      .eq('conversation_id', conversation.id)
      .eq('message_id', event.replyToMid)
      .maybeSingle()
    replyToInternalId = (data?.id as string | undefined) ?? null
  }

  const { count: priorCount } = await db
    .from('messages')
    .select('id', { count: 'exact', head: true })
    .eq('conversation_id', conversation.id)
    .eq('sender_type', 'customer')
  const isFirstInboundMessage = (priorCount ?? 0) === 0

  const createdAt = new Date(event.timestamp).toISOString()
  const rows = []
  for (const part of parts) {
    const mediaUrl = part.mediaUrl ? await mirrorUrl(conn.accountId, part.mid, part.mediaUrl, event.timestamp) : null
    rows.push({
      conversation_id: conversation.id,
      sender_type: 'customer',
      content_type: part.contentType,
      content_text: part.contentText,
      media_url: mediaUrl,
      message_id: part.mid,
      status: 'delivered',
      created_at: createdAt,
      reply_to_message_id: replyToInternalId,
      interactive_reply_id: part.interactiveReplyId,
    })
  }
  const { data: inserted, error: insertErr } = await db
    .from('messages')
    .upsert(rows, { onConflict: 'conversation_id,message_id', ignoreDuplicates: true })
    .select('id')
  if (insertErr) {
    console.error('[messenger] inserting the message failed:', JSON.stringify(safeErrorSummary(insertErr)))
    return
  }
  if (!inserted || inserted.length === 0) return // redelivery

  const first = parts[0]
  const preview = first.contentText || `[${first.contentType}]`
  const { error: bumpErr } = await db.rpc('bump_conversation_on_inbound', {
    p_conversation_id: conversation.id,
    p_last_message_text: preview,
  })
  if (bumpErr) console.error('[messenger] updating the conversation failed:', bumpErr.code)
  await reopenClosedConversation(db, conversation)
  await saveSource(db, conversation.id, source)

  const inboundText = parts.map((p) => p.contentText).filter(Boolean).join('\n')
  const interactiveReplyId = first.interactiveReplyId
  const userId = conn.connectedBy ?? ''

  const flowResult = await dispatchInboundToFlows({
    accountId: conn.accountId,
    userId,
    contactId: contact.id,
    conversationId: conversation.id,
    message: interactiveReplyId
      ? { kind: 'interactive_reply', reply_id: interactiveReplyId, reply_title: first.contentText ?? '', meta_message_id: first.mid }
      : { kind: 'text', text: inboundText, meta_message_id: first.mid },
    isFirstInboundMessage,
  })

  const triggers: ('new_contact_created' | 'first_inbound_message' | 'new_message_received' | 'keyword_match' | 'interactive_reply')[] = []
  if (!flowResult.consumed) {
    triggers.push('new_message_received', 'keyword_match')
    if (interactiveReplyId) triggers.push('interactive_reply')
  }
  if (contactOutcome.created) triggers.unshift('new_contact_created')
  if (isFirstInboundMessage) triggers.unshift('first_inbound_message')
  for (const triggerType of triggers) {
    await runAutomationsForTrigger({
      accountId: conn.accountId,
      triggerType,
      contactId: contact.id,
      context: {
        message_text: inboundText,
        conversation_id: conversation.id,
        interactive_reply_id: interactiveReplyId ?? undefined,
      },
    }).catch((err) => logMetaError('messenger', 'automations dispatch failed', err))
  }

  const understandable = parts.some((p) => ['image', 'audio', 'document'].includes(p.contentType))
  if (
    !flowResult.consumed &&
    (!interactiveReplyId || isAiBookingSlotReply(interactiveReplyId)) &&
    (inboundText.trim() || understandable)
  ) {
    if (conn.aiEnabled) {
      await dispatchInboundToAiReply({
        accountId: conn.accountId,
        conversationId: conversation.id,
        contactId: contact.id,
        configOwnerUserId: userId,
      })
    } else {
      await assignChatWithoutAi(db, { accountId: conn.accountId, conversationId: conversation.id, contactId: contact.id })
    }
  }

  await dispatchWebhookEvent(db, conn.accountId, 'message.received', {
    conversation_id: conversation.id,
    contact_id: contact.id,
    whatsapp_message_id: first.mid,
    content_type: first.contentType,
    text: inboundText || null,
    channel: 'messenger',
  })
}

/** Messenger reports reads as a watermark: everything we sent up to that time was seen. */
async function handleRead(
  db: SupabaseClient,
  conn: MessengerConnection,
  event: Extract<MessengerEvent, { kind: 'read' }>,
): Promise<void> {
  const { data: contact } = await db
    .from('contacts')
    .select('id')
    .eq('account_id', conn.accountId)
    .eq('messenger_id', event.psid)
    .maybeSingle()
  if (!contact) return
  const { data: convs } = await db
    .from('conversations')
    .select('id')
    .eq('account_id', conn.accountId)
    .eq('contact_id', contact.id as string)
    .eq('channel', 'messenger')
  const ids = (convs ?? []).map((c) => c.id as string)
  if (ids.length === 0) return
  await db
    .from('messages')
    .update({ status: 'read' })
    .in('conversation_id', ids)
    .neq('sender_type', 'customer')
    .eq('status', 'sent')
    .lte('created_at', new Date(event.watermark).toISOString())
}

/** An m.me link or an ad opening the chat, before any message. */
async function handleReferral(
  db: SupabaseClient,
  conn: MessengerConnection,
  event: Extract<MessengerEvent, { kind: 'referral' }>,
): Promise<void> {
  const contactOutcome = await findOrCreateContact(db, conn, event.psid)
  if (!contactOutcome) return
  const convResult = await findOrCreateConversation(db, conn, contactOutcome.contact.id)
  if (!convResult) return
  await saveSource(db, convResult.conversation.id, messengerReferralSource(event.referral, new Date(event.timestamp).toISOString()))
}

/**
 * Meta echoes every message the Page sends. Ours (AI, flows, the inbox)
 * are already saved; anything else was typed by a person in Meta
 * Business Suite or the Page inbox, so it's saved as the team's and the
 * AI steps back on that chat (the inbox banner turns it back on).
 */
async function handleEcho(
  db: SupabaseClient,
  conn: MessengerConnection,
  event: Extract<MessengerEvent, { kind: 'echo' }>,
): Promise<void> {
  if (wasSentByUsOnMessenger(event.mid)) return
  await new Promise((r) => setTimeout(r, ECHO_SETTLE_MS))
  if (wasSentByUsOnMessenger(event.mid)) return
  const { data: known } = await db.from('messages').select('id').eq('message_id', event.mid).limit(1)
  if (known && known.length > 0) return
  // Sent through this app from another server instance: it saves its own row.
  if (isOwnAppEcho(event.appId)) return

  const { data: contact } = await db
    .from('contacts')
    .select('id')
    .eq('account_id', conn.accountId)
    .eq('messenger_id', event.psid)
    .maybeSingle()
  if (!contact) return
  const convResult = await findOrCreateConversation(db, conn, contact.id as string)
  if (!convResult) return
  const conversationId = convResult.conversation.id

  const media = event.attachments.find((a) => a.url && ['image', 'video', 'audio', 'file'].includes(a.type))
  const contentType = media ? (media.type === 'file' ? 'document' : media.type) : 'text'
  const mediaUrl = media?.url ? await mirrorUrl(conn.accountId, event.mid, media.url, event.timestamp) : null
  if (!event.text && !mediaUrl) return
  const { error } = await db.from('messages').upsert(
    {
      conversation_id: conversationId,
      sender_type: 'agent',
      content_type: contentType,
      content_text: event.text,
      media_url: mediaUrl,
      message_id: event.mid,
      status: 'sent',
      created_at: new Date(event.timestamp).toISOString(),
    },
    { onConflict: 'conversation_id,message_id', ignoreDuplicates: true },
  )
  if (error) {
    console.error('[messenger] saving a reply typed in Meta failed:', error.code)
    return
  }
  const now = new Date().toISOString()
  await db
    .from('conversations')
    .update({
      last_message_text: event.text || `[${contentType}]`,
      last_message_at: now,
      updated_at: now,
      ai_autoreply_disabled: true,
    })
    .eq('id', conversationId)
}
