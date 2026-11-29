import type { SupabaseClient } from '@supabase/supabase-js'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import type { MediaKind } from '@/lib/whatsapp/meta-api'
import { interactivePayloadPreviewText } from '@/lib/whatsapp/interactive'
import {
  MEDIA_KINDS,
  SendMessageError,
  type SendMessageParams,
  type SendMessageResult,
} from '@/lib/whatsapp/send-message'
import { toInstagramText } from '@/lib/instagram/format'
import { humanReplyWindow } from '@/lib/meta/conversation'
import { logMetaError } from '@/lib/meta/log'
import {
  deliverMessengerMedia,
  deliverMessengerText,
  loadMessengerRecipient,
  MESSENGER_HUMAN_WINDOW_CLOSED_MESSAGE,
  MessengerSendError,
} from './send'

/**
 * A person answering a Messenger chat from the inbox. Within 24 hours of
 * the customer's last message it is a normal reply; from 24 hours to 7
 * days it goes tagged HUMAN_AGENT; after that Messenger refuses (409).
 * The AI steps back on the chat (the inbox banner turns it back on) and
 * any active Flow run pauses, as with Instagram and WhatsApp.
 */
export async function sendMessengerFromConversation(
  db: SupabaseClient,
  accountId: string,
  conversation: { id: string; contact_id: string },
  params: SendMessageParams,
): Promise<SendMessageResult> {
  const { messageType, contentText, mediaUrl, interactivePayload } = params
  if (messageType === 'template' || messageType === 'location') {
    throw new SendMessageError('bad_request', 'Messenger no admite plantillas de WhatsApp ni ubicaciones.', 400)
  }

  const replyWindow = await humanReplyWindow(db, conversation.id)
  if (replyWindow === 'closed') {
    throw new SendMessageError('window_closed', MESSENGER_HUMAN_WINDOW_CLOSED_MESSAGE, 409)
  }

  let mid = ''
  let persistedText: string | null = null
  try {
    const to = await loadMessengerRecipient(db, accountId, conversation.contact_id)
    if ((MEDIA_KINDS as readonly string[]).includes(messageType)) {
      const sent = await deliverMessengerMedia(to, messageType as MediaKind, mediaUrl!, contentText, replyWindow)
      mid = sent.mediaMid
      persistedText = contentText ? toInstagramText(contentText) : null
    } else if (messageType === 'interactive') {
      const p = interactivePayload!
      const choices =
        p.kind === 'buttons'
          ? p.buttons.map((b) => ({ title: b.title, payload: b.id }))
          : p.sections.flatMap((sec) => sec.rows.map((r) => ({ title: r.title, payload: r.id })))
      const mids = await deliverMessengerText(to, p.body, choices, replyWindow)
      mid = mids[mids.length - 1] ?? ''
      persistedText = toInstagramText(p.body)
    } else {
      const mids = await deliverMessengerText(to, contentText ?? '', undefined, replyWindow)
      mid = mids[0] ?? ''
      persistedText = toInstagramText(contentText ?? '')
    }
  } catch (err) {
    if (err instanceof MessengerSendError) {
      const status = err.code === 'window_closed' ? 409 : err.code === 'meta_error' ? 502 : 400
      if (err.code === 'meta_error') logMetaError('messenger', 'inbox send failed', err)
      throw new SendMessageError(err.code, err.message, status)
    }
    throw err
  }

  const { data: messageRecord, error: msgError } = await db
    .from('messages')
    .insert({
      conversation_id: conversation.id,
      sender_type: 'agent',
      content_type: messageType,
      content_text: persistedText,
      media_url: mediaUrl || null,
      interactive_payload: messageType === 'interactive' ? interactivePayload : null,
      message_id: mid || null,
      status: 'sent',
      reply_to_message_id: params.replyToMessageId || null,
    })
    .select()
    .single()
  if (msgError) {
    throw new SendMessageError('db_error', `Message sent to Messenger but failed to save to DB: ${msgError.code ?? ''}`, 500)
  }

  const now = new Date().toISOString()
  await db
    .from('conversations')
    .update({
      last_message_text:
        messageType === 'interactive' ? interactivePayloadPreviewText(interactivePayload!) : persistedText || `[${messageType}]`,
      last_message_at: now,
      updated_at: now,
      ai_autoreply_disabled: true,
    })
    .eq('id', conversation.id)

  try {
    await supabaseAdmin()
      .from('flow_runs')
      .update({ status: 'paused_by_agent', ended_at: now, end_reason: 'agent_replied' })
      .eq('account_id', accountId)
      .eq('contact_id', conversation.contact_id)
      .eq('status', 'active')
  } catch (err) {
    console.error('[flows] pause-on-agent-send threw:', err instanceof Error ? err.message : err)
  }

  return { messageId: messageRecord.id, whatsappMessageId: mid }
}
