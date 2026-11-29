import type { SupabaseClient } from '@supabase/supabase-js'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import type { InteractiveButton, InteractiveListSection, MediaKind } from '@/lib/whatsapp/meta-api'
import type { InteractiveMessagePayload } from '@/lib/whatsapp/interactive'
import type { MessageMetadata } from '@/types'
import { splitInstagramText, toInstagramText } from '@/lib/instagram/format'
import type { MessagingWindow } from '@/lib/meta/window'
import { logMetaWarning } from '@/lib/meta/log'
import {
  isMessengerWindowError,
  sendMessengerMessage,
  sendMessengerSenderAction,
  type MessengerAttachmentType,
  type MessengerOutbound,
} from './api'
import { loadMessengerConnection, type MessengerConnection } from './connection'

// ============================================================
// Outbound Messenger messages. The engine senders (flows/meta-send.ts,
// automations) and the inbox send core hand off here when the
// conversation's channel is 'messenger', so the AI agent, flows and
// automations reach Messenger customers through the same calls.
// Messenger shows plain text, like Instagram, so the same formatter
// drops the WhatsApp markers and splits long replies.
// ============================================================

// Our own message ids for a few minutes, so their echoes aren't taken
// for a person typing in Meta Business Suite (see inbound.ts).
const SENT_TTL_MS = 10 * 60 * 1000
const sentMids = new Map<string, number>()

export function rememberMessengerMid(mid: string, now: number = Date.now()): void {
  if (!mid) return
  sentMids.set(mid, now)
  if (sentMids.size > 2000) {
    for (const [key, at] of sentMids) if (now - at > SENT_TTL_MS) sentMids.delete(key)
  }
}

export function wasSentByUsOnMessenger(mid: string, now: number = Date.now()): boolean {
  const at = sentMids.get(mid)
  return at != null && now - at <= SENT_TTL_MS
}

export class MessengerSendError extends Error {
  constructor(
    message: string,
    readonly code: 'not_connected' | 'no_recipient' | 'window_closed' | 'meta_error',
  ) {
    super(message)
    this.name = 'MessengerSendError'
  }
}

export const MESSENGER_WINDOW_CLOSED_MESSAGE =
  'Pasaron más de 24 horas desde el último mensaje del cliente; Messenger no permite escribirle hasta que vuelva a escribir.'
export const MESSENGER_HUMAN_WINDOW_CLOSED_MESSAGE =
  'Pasaron más de 7 días desde el último mensaje del cliente; Messenger no permite escribirle hasta que vuelva a escribir.'
export const MESSENGER_HUMAN_AGENT_REFUSED_MESSAGE =
  'Pasaron más de 24 horas desde el último mensaje del cliente. Messenger solo permite responder hasta 7 días después con la etiqueta de agente humano, y Meta la rechazó (la app necesita el permiso Human Agent aprobado).'

export interface MessengerRecipient {
  conn: MessengerConnection
  psid: string
}

export async function loadMessengerRecipient(
  db: SupabaseClient,
  accountId: string,
  contactId: string,
): Promise<MessengerRecipient> {
  // The token table is service-role only; the caller already scoped the account.
  const conn = await loadMessengerConnection(supabaseAdmin(), accountId)
  if (!conn) throw new MessengerSendError('Messenger no está conectado en esta cuenta', 'not_connected')
  const { data: contact } = await db
    .from('contacts')
    .select('messenger_id')
    .eq('id', contactId)
    .eq('account_id', accountId)
    .maybeSingle()
  const psid = contact?.messenger_id as string | undefined
  if (!psid) throw new MessengerSendError('El contacto no tiene una conversación de Messenger', 'no_recipient')
  return { conn, psid }
}

async function deliver(to: MessengerRecipient, message: MessengerOutbound, window?: MessagingWindow): Promise<string> {
  try {
    const mid = await sendMessengerMessage(to.conn.pageId, to.conn.accessToken, to.psid, message, window)
    rememberMessengerMid(mid)
    return mid
  } catch (err) {
    if (isMessengerWindowError(err)) {
      throw new MessengerSendError(
        window === 'human_agent' ? MESSENGER_HUMAN_AGENT_REFUSED_MESSAGE : MESSENGER_WINDOW_CLOSED_MESSAGE,
        'window_closed',
      )
    }
    throw new MessengerSendError(err instanceof Error ? err.message : String(err), 'meta_error')
  }
}

export async function deliverMessengerText(
  to: MessengerRecipient,
  text: string,
  quickReplies?: { title: string; payload: string }[],
  window?: MessagingWindow,
): Promise<string[]> {
  const parts = splitInstagramText(toInstagramText(text))
  const mids: string[] = []
  for (let i = 0; i < parts.length; i++) {
    const last = i === parts.length - 1
    mids.push(await deliver(to, { kind: 'text', text: parts[i], quickReplies: last ? quickReplies : undefined }, window))
  }
  return mids
}

export function messengerAttachmentType(kind: MediaKind): MessengerAttachmentType {
  return kind === 'document' ? 'file' : kind
}

/** Media first, then its caption as a text (attachments carry none). */
export async function deliverMessengerMedia(
  to: MessengerRecipient,
  kind: MediaKind,
  url: string,
  caption?: string | null,
  window?: MessagingWindow,
): Promise<{ mediaMid: string; captionMids: string[] }> {
  const mediaMid = await deliver(to, { kind: 'attachment', type: messengerAttachmentType(kind), url }, window)
  const captionMids = caption?.trim() ? await deliverMessengerText(to, caption, undefined, window) : []
  return { mediaMid, captionMids }
}

async function persistBotMessage(
  db: SupabaseClient,
  conversationId: string,
  row: Record<string, unknown>,
  preview: string,
): Promise<void> {
  const { error } = await db.from('messages').insert({
    conversation_id: conversationId,
    sender_type: 'bot',
    status: 'sent',
    ...row,
  })
  if (error) throw new Error(`sent to Messenger but DB insert failed: ${error.code ?? error.message}`)
  const now = new Date().toISOString()
  await db
    .from('conversations')
    .update({ last_message_text: preview, last_message_at: now, updated_at: now })
    .eq('id', conversationId)
}

interface EngineBase {
  accountId: string
  conversationId: string
  contactId: string
  aiGenerated?: boolean
}

export async function messengerEngineSendText(args: EngineBase & { text: string }): Promise<{ whatsapp_message_id: string }> {
  const db = supabaseAdmin()
  const to = await loadMessengerRecipient(db, args.accountId, args.contactId)
  const mids = await deliverMessengerText(to, args.text)
  const text = toInstagramText(args.text)
  await persistBotMessage(
    db,
    args.conversationId,
    { content_type: 'text', content_text: text, message_id: mids[0] ?? null, ai_generated: args.aiGenerated ?? false },
    text,
  )
  return { whatsapp_message_id: mids[0] ?? '' }
}

export async function messengerEngineSendMedia(
  args: EngineBase & { kind: MediaKind; link: string; caption?: string; metadata?: MessageMetadata },
): Promise<{ whatsapp_message_id: string }> {
  const db = supabaseAdmin()
  const to = await loadMessengerRecipient(db, args.accountId, args.contactId)
  const { mediaMid } = await deliverMessengerMedia(to, args.kind, args.link, args.caption)
  const caption = args.caption ? toInstagramText(args.caption) : null
  await persistBotMessage(
    db,
    args.conversationId,
    {
      content_type: args.kind,
      content_text: caption,
      media_url: args.link,
      message_id: mediaMid,
      metadata: args.metadata ?? null,
      ai_generated: args.aiGenerated ?? false,
    },
    caption || `[${args.kind}]`,
  )
  return { whatsapp_message_id: mediaMid }
}

/** WhatsApp buttons and list rows become Messenger quick replies (≤13, ≤20 characters). */
export async function messengerEngineSendChoices(
  args: EngineBase & {
    bodyText: string
    buttons?: InteractiveButton[]
    sections?: InteractiveListSection[]
    payload: InteractiveMessagePayload
  },
): Promise<{ whatsapp_message_id: string }> {
  const db = supabaseAdmin()
  const to = await loadMessengerRecipient(db, args.accountId, args.contactId)
  const choices = [
    ...(args.buttons ?? []).map((b) => ({ title: b.title, payload: b.id })),
    ...(args.sections ?? []).flatMap((s) => s.rows.map((r) => ({ title: r.title, payload: r.id }))),
  ]
  const mids = await deliverMessengerText(to, args.bodyText, choices)
  const body = toInstagramText(args.bodyText)
  await persistBotMessage(
    db,
    args.conversationId,
    {
      content_type: 'interactive',
      content_text: body,
      interactive_payload: args.payload,
      message_id: mids[mids.length - 1] ?? null,
      ai_generated: args.aiGenerated ?? false,
    },
    body,
  )
  return { whatsapp_message_id: mids[mids.length - 1] ?? '' }
}

/** "Seen" plus, optionally, "typing…". Best-effort, never throws. */
export async function messengerMarkRead(
  db: SupabaseClient,
  args: { accountId: string; conversationId: string; typing?: boolean },
): Promise<void> {
  try {
    const { data: conv } = await db
      .from('conversations')
      .select('contact_id')
      .eq('id', args.conversationId)
      .eq('account_id', args.accountId)
      .maybeSingle()
    if (!conv?.contact_id) return
    const to = await loadMessengerRecipient(db, args.accountId, conv.contact_id as string)
    await sendMessengerSenderAction(to.conn.pageId, to.conn.accessToken, to.psid, 'mark_seen')
    if (args.typing) await sendMessengerSenderAction(to.conn.pageId, to.conn.accessToken, to.psid, 'typing_on')
  } catch (err) {
    logMetaWarning('messenger', 'mark-read failed', err)
  }
}
