import {
  markMessageRead,
  sendInteractiveButtons,
  sendInteractiveList,
  sendMediaMessage,
  sendTextMessage,
  type InteractiveButton,
  type InteractiveListSection,
  type MediaKind,
} from '@/lib/whatsapp/meta-api'
import type { InteractiveMessagePayload } from '@/lib/whatsapp/interactive'
import type { MessageMetadata } from '@/types'
import { whatsappAccessToken } from '@/lib/whatsapp/app-config'
import {
  sanitizePhoneForMeta,
  isValidE164,
  phoneVariants,
  isRecipientNotAllowedError,
} from '@/lib/whatsapp/phone-utils'
import { supabaseAdmin } from './admin-client'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  conversationChannel,
  instagramEngineSendChoices,
  instagramEngineSendMedia,
  instagramEngineSendText,
  instagramMarkRead,
} from '@/lib/instagram/send'
import {
  messengerEngineSendChoices,
  messengerEngineSendMedia,
  messengerEngineSendText,
  messengerMarkRead,
} from '@/lib/messenger/send'

// ------------------------------------------------------------
// Flows-side Meta sender (interactive variants).
//
// Mirrors src/lib/automations/meta-send.ts (engineSendText /
// engineSendTemplate) but emits interactive button + list messages.
// Kept separate from the automations file so the two engines don't
// fight over each other's shape — once both stabilize, the
// phone-variant retry + DB persistence are obvious extraction
// candidates into a shared base.
//
// PR #1 ships this in isolation: callers don't exist yet. PR #2
// brings the flow runner online and wires it up. Shipping it now
// keeps the foundation PR self-contained and unit-testable.
// ------------------------------------------------------------

export interface SendableContact {
  id: string
  /** Either a sanitized E.164 phone or, when the contact has no usable
   *  phone, their BSUID (whatsapp_user_id) — Meta accepts a BSUID
   *  directly as the `to` recipient on send requests. */
  recipient: string
  isBsuid: boolean
}

/**
 * Resolve who to actually send to, preferring phone but falling back to
 * the contact's BSUID (whatsapp_user_id) when Meta never gave us a phone
 * for this user — see contacts.whatsapp_user_id / migration 054. Contacts
 * with neither are un-sendable.
 */
export async function loadSendableContact(
  db: SupabaseClient,
  contactId: string,
  accountId: string,
): Promise<SendableContact> {
  const { data: contact, error } = await db
    .from('contacts')
    .select('id, phone, whatsapp_user_id')
    .eq('id', contactId)
    .eq('account_id', accountId)
    .maybeSingle()
  if (error || !contact || (!contact.phone && !contact.whatsapp_user_id)) {
    throw new Error('contact not found for this account')
  }
  if (contact.phone) {
    const sanitized = sanitizePhoneForMeta(contact.phone)
    if (isValidE164(sanitized)) {
      return { id: contact.id, recipient: sanitized, isBsuid: false }
    }
    if (!contact.whatsapp_user_id) {
      throw new Error(`contact phone invalid: ${contact.phone}`)
    }
  }
  return { id: contact.id, recipient: contact.whatsapp_user_id as string, isBsuid: true }
}

/**
 * Send to a resolved contact, applying the phone-variant retry (and
 * persisting whichever variant worked) only when sending by phone. A
 * BSUID has no format variants — Meta either accepts it or it doesn't
 * exist — so it's a single attempt.
 */
export async function sendToContact(
  db: SupabaseClient,
  contact: SendableContact,
  send: (to: string) => Promise<string>,
): Promise<string> {
  if (contact.isBsuid) {
    return send(contact.recipient)
  }
  const variants = phoneVariants(contact.recipient)
  let workingPhone = contact.recipient
  let waMessageId = ''
  let lastError: unknown = null
  for (const v of variants) {
    try {
      waMessageId = await send(v)
      workingPhone = v
      lastError = null
      break
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (!isRecipientNotAllowedError(msg)) throw err
      lastError = err
    }
  }
  if (lastError) throw lastError
  if (workingPhone !== contact.recipient) {
    await db.from('contacts').update({ phone: workingPhone }).eq('id', contact.id)
  }
  return waMessageId
}

/**
 * Mark the customer's latest message in a conversation as read on
 * WhatsApp (blue ticks), optionally with a "typing…" indicator.
 * Best-effort and never throws: a failed read receipt must not stop the
 * reply that follows it. Uses whichever client it's given, so a caller
 * with a user session goes through RLS.
 */
export async function engineMarkRead(
  db: SupabaseClient,
  args: { accountId: string; conversationId: string; typing?: boolean },
): Promise<void> {
  try {
    const channel = await conversationChannel(db, args.conversationId)
    if (channel === 'instagram') {
      await instagramMarkRead(db, args)
      return
    }
    if (channel === 'messenger') {
      await messengerMarkRead(db, args)
      return
    }
    const { data: last } = await db
      .from('messages')
      .select('message_id')
      .eq('conversation_id', args.conversationId)
      .eq('sender_type', 'customer')
      .not('message_id', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (!last?.message_id) return

    const { data: config } = await db
      .from('whatsapp_config')
      .select('phone_number_id, access_token')
      .eq('account_id', args.accountId)
      .maybeSingle()
    if (!config) return

    await markMessageRead({
      phoneNumberId: config.phone_number_id,
      accessToken: whatsappAccessToken(config),
      messageId: last.message_id,
      typing: args.typing,
    })
  } catch (err) {
    console.warn(
      '[whatsapp] mark-read failed:',
      err instanceof Error ? err.message : err,
    )
  }
}

interface SendTextEngineArgs {
  /** Account-level tenancy key. Drives contact + whatsapp_config
   *  lookups so a flow authored by user A still sends through the
   *  WhatsApp number user B saved on the same account. */
  accountId: string
  /** Original author of the flow — used for INSERT audit columns
   *  and for resolving the agent's identity in logs. Not consulted
   *  for tenancy. */
  userId: string
  conversationId: string
  contactId: string
  text: string
  /** Marks the persisted message row `ai_generated = true` so the inbox
   *  badges it as an AI reply. Only the auto-reply bot sets this;
   *  deterministic Flow/automation sends leave it false. */
  aiGenerated?: boolean
}

/**
 * Send a plain-text WhatsApp message from the Flows engine.
 *
 * Used by the runner's `send_message` and `collect_input` nodes —
 * both prompt the customer with text and either auto-advance (the
 * send_message case) or suspend awaiting a text reply (collect_input).
 *
 * Wraps the same phone-variant retry + DB persistence pattern as the
 * interactive senders; the duplication will be DRY'd into a shared
 * `engineSendBase` once the v2 features (templates with variables,
 * media sends) settle.
 */
export async function engineSendText(
  args: SendTextEngineArgs,
): Promise<{ whatsapp_message_id: string }> {
  const db = supabaseAdmin()

  // Instagram conversations (migration 078) go out as Instagram DMs,
  // Messenger ones (085) from the Facebook Page.
  const channel = await conversationChannel(db, args.conversationId)
  if (channel === 'instagram') return instagramEngineSendText(args)
  if (channel === 'messenger') return messengerEngineSendText(args)

  const contact = await loadSendableContact(db, args.contactId, args.accountId)

  const { data: config, error: configErr } = await db
    .from('whatsapp_config')
    .select('*')
    .eq('account_id', args.accountId)
    .single()
  if (configErr || !config) {
    throw new Error('WhatsApp not configured for this account')
  }

  const accessToken = whatsappAccessToken(config)

  const waMessageId = await sendToContact(db, contact, async (to) => {
    const r = await sendTextMessage({
      phoneNumberId: config.phone_number_id,
      accessToken,
      to,
      toIsBsuid: contact.isBsuid,
      text: args.text,
    })
    return r.messageId
  })

  const { error: msgErr } = await db.from('messages').insert({
    conversation_id: args.conversationId,
    sender_type: 'bot',
    content_type: 'text',
    content_text: args.text,
    message_id: waMessageId,
    status: 'sent',
    ai_generated: args.aiGenerated ?? false,
  })
  if (msgErr) {
    throw new Error(`sent to Meta but DB insert failed: ${msgErr.message}`)
  }

  await db
    .from('conversations')
    .update({
      last_message_text: args.text,
      last_message_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', args.conversationId)

  return { whatsapp_message_id: waMessageId }
}

interface SendMediaEngineArgs {
  accountId: string
  userId: string
  conversationId: string
  contactId: string
  kind: MediaKind
  /** Public URL Meta fetches at send time. */
  link: string
  caption?: string
  /** Document-only; ignored by Meta for image/video. */
  filename?: string
  /** Structured detail riding the persisted message row — e.g. a
   *  `product_card` (name/price/currency/description) so the inbox
   *  thread renders a rich card instead of a bare media bubble. Never
   *  sent to Meta; the caption above is what the customer actually sees
   *  on WhatsApp. */
  metadata?: MessageMetadata
  /** See `SendTextEngineArgs.aiGenerated`. */
  aiGenerated?: boolean
}

/**
 * Send an image / video / document from the Flows engine.
 *
 * Used by the runner's `send_media` node. Auto-advances after the
 * send lands (same suspend semantics as send_message). Same
 * phone-variant retry + DB persistence as the text/interactive
 * senders; persists the outgoing message with `content_type` matching
 * the media kind so the inbox renders the right preview.
 */
export async function engineSendMedia(
  args: SendMediaEngineArgs,
): Promise<{ whatsapp_message_id: string }> {
  const db = supabaseAdmin()

  const channel = await conversationChannel(db, args.conversationId)
  if (channel === 'instagram') return instagramEngineSendMedia(args)
  if (channel === 'messenger') return messengerEngineSendMedia(args)

  const contact = await loadSendableContact(db, args.contactId, args.accountId)

  const { data: config, error: configErr } = await db
    .from('whatsapp_config')
    .select('*')
    .eq('account_id', args.accountId)
    .single()
  if (configErr || !config) {
    throw new Error('WhatsApp not configured for this account')
  }

  const accessToken = whatsappAccessToken(config)

  const waMessageId = await sendToContact(db, contact, async (to) => {
    const r = await sendMediaMessage({
      phoneNumberId: config.phone_number_id,
      accessToken,
      to,
      toIsBsuid: contact.isBsuid,
      kind: args.kind,
      link: args.link,
      caption: args.caption,
      filename: args.filename,
    })
    return r.messageId
  })

  // content_type='image'|'video'|'document' — these are already in the
  // messages_content_type_check constraint (migration 001 + 010).
  // content_text carries the caption (or empty) so the conversation
  // list preview shows something meaningful when the user glances at it.
  const preview = args.caption?.trim() || `[${args.kind}]`
  const { error: msgErr } = await db.from('messages').insert({
    conversation_id: args.conversationId,
    sender_type: 'bot',
    content_type: args.kind,
    content_text: args.caption ?? null,
    // The inbox draws the picture/file from this; without it the bubble
    // says "unavailable" even though the customer got it.
    media_url: args.link,
    message_id: waMessageId,
    status: 'sent',
    metadata: args.metadata ?? null,
    ai_generated: args.aiGenerated ?? false,
  })
  if (msgErr) {
    throw new Error(`sent to Meta but DB insert failed: ${msgErr.message}`)
  }

  await db
    .from('conversations')
    .update({
      last_message_text: preview,
      last_message_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', args.conversationId)

  return { whatsapp_message_id: waMessageId }
}

interface SendInteractiveButtonsEngineArgs {
  accountId: string
  userId: string
  conversationId: string
  contactId: string
  bodyText: string
  buttons: InteractiveButton[]
  headerText?: string
  footerText?: string
  /** See `SendTextEngineArgs.aiGenerated`. */
  aiGenerated?: boolean
}

interface SendInteractiveListEngineArgs {
  accountId: string
  userId: string
  conversationId: string
  contactId: string
  bodyText: string
  buttonLabel: string
  sections: InteractiveListSection[]
  headerText?: string
  footerText?: string
  /** See `SendTextEngineArgs.aiGenerated`. */
  aiGenerated?: boolean
}

/**
 * Send an interactive-button WhatsApp message from the Flows engine.
 *
 * Persists the outgoing message to `messages` with
 * `content_type='interactive'` and `sender_type='bot'` so the inbox
 * surfaces it with the "Button reply" affordance and the conversation
 * thread reflects the bot's prompt.
 *
 * Returns the Meta message id so the caller (engine) can stash it on
 * the `flow_runs.last_prompt_message_id` field for later reference.
 */
export async function engineSendInteractiveButtons(
  args: SendInteractiveButtonsEngineArgs,
): Promise<{ whatsapp_message_id: string }> {
  return sendInteractiveViaMeta({ ...args, kind: 'buttons' })
}

/**
 * Send an interactive-list WhatsApp message from the Flows engine.
 * Used when the flow needs more than 3 options (Meta's button cap).
 */
export async function engineSendInteractiveList(
  args: SendInteractiveListEngineArgs,
): Promise<{ whatsapp_message_id: string }> {
  return sendInteractiveViaMeta({ ...args, kind: 'list' })
}

type SendInput =
  | (SendInteractiveButtonsEngineArgs & { kind: 'buttons' })
  | (SendInteractiveListEngineArgs & { kind: 'list' })

async function sendInteractiveViaMeta(
  input: SendInput,
): Promise<{ whatsapp_message_id: string }> {
  const db = supabaseAdmin()

  // Instagram and Messenger have no WhatsApp buttons or lists: they go as quick replies.
  const channel = await conversationChannel(db, input.conversationId)
  if (channel === 'instagram' || channel === 'messenger') {
    return (channel === 'messenger' ? messengerEngineSendChoices : instagramEngineSendChoices)({
      ...input,
      buttons: input.kind === 'buttons' ? input.buttons : undefined,
      sections: input.kind === 'list' ? input.sections : undefined,
      payload:
        input.kind === 'buttons'
          ? { kind: 'buttons', body: input.bodyText, header: input.headerText, footer: input.footerText, buttons: input.buttons }
          : {
              kind: 'list',
              body: input.bodyText,
              header: input.headerText,
              footer: input.footerText,
              button_label: input.buttonLabel,
              sections: input.sections,
            },
    })
  }

  // Scope the contact + whatsapp_config lookups by account_id —
  // same defense-in-depth rationale as automations/meta-send.ts.
  // Migration 017 moved both tables to account-scoped tenancy.
  const contact = await loadSendableContact(db, input.contactId, input.accountId)

  const { data: config, error: configErr } = await db
    .from('whatsapp_config')
    .select('*')
    .eq('account_id', input.accountId)
    .single()
  if (configErr || !config) {
    throw new Error('WhatsApp not configured for this account')
  }

  const accessToken = whatsappAccessToken(config)

  // Same phone-variant retry as automations/meta-send.ts (skipped for
  // BSUID recipients — see sendToContact). Numbers registered with/
  // without a trunk 0 + Meta's sandbox quirks all need this to
  // reliably land a message.
  const waMessageId = await sendToContact(db, contact, async (to) => {
    if (input.kind === 'buttons') {
      const r = await sendInteractiveButtons({
        phoneNumberId: config.phone_number_id,
        accessToken,
        to,
        toIsBsuid: contact.isBsuid,
        bodyText: input.bodyText,
        buttons: input.buttons,
        headerText: input.headerText,
        footerText: input.footerText,
      })
      return r.messageId
    }
    const r = await sendInteractiveList({
      phoneNumberId: config.phone_number_id,
      accessToken,
      to,
      toIsBsuid: contact.isBsuid,
      bodyText: input.bodyText,
      buttonLabel: input.buttonLabel,
      sections: input.sections,
      headerText: input.headerText,
      footerText: input.footerText,
    })
    return r.messageId
  })

  // Persist the bot's prompt to the messages table so it appears in
  // the inbox. content_type='interactive' is supported as of
  // migration 010; sender_type='bot' distinguishes flow sends from
  // manual agent sends (the conversation list preview will pick up
  // last_message_text as a sensible summary).
  //
  // We do NOT set interactive_reply_id here — that column is reserved
  // for the customer's tap on this message, populated by the webhook
  // when their reply arrives. We DO persist the structured payload so
  // the inbox thread re-renders the buttons/rows the bot sent (round-
  // trip), matching the composer + automation send paths.
  const interactivePayload: InteractiveMessagePayload =
    input.kind === 'buttons'
      ? {
          kind: 'buttons',
          body: input.bodyText,
          header: input.headerText,
          footer: input.footerText,
          buttons: input.buttons,
        }
      : {
          kind: 'list',
          body: input.bodyText,
          header: input.headerText,
          footer: input.footerText,
          button_label: input.buttonLabel,
          sections: input.sections,
        }

  const { error: msgErr } = await db.from('messages').insert({
    conversation_id: input.conversationId,
    sender_type: 'bot',
    content_type: 'interactive',
    content_text: input.bodyText,
    interactive_payload: interactivePayload,
    message_id: waMessageId,
    status: 'sent',
    ai_generated: input.aiGenerated ?? false,
  })
  if (msgErr) {
    throw new Error(`sent to Meta but DB insert failed: ${msgErr.message}`)
  }

  await db
    .from('conversations')
    .update({
      last_message_text: input.bodyText,
      last_message_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', input.conversationId)

  return { whatsapp_message_id: waMessageId }
}
