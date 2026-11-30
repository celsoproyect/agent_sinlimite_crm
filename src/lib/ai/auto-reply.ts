import { loadCustomerMemory } from './customer-memory'
import { supabaseAdmin } from './admin-client'
import { loadAiConfig } from './config'
import { buildConversationContext } from './context'
import { retrieveKnowledge, retrieveKnowledgeFromKb, getKnowledgeBaseRoster } from './knowledge'
import { getAttachmentRoster, searchAttachments } from './attachments'
import { aiLeadStages, applyLeadCapture, getCustomFieldRoster, getLeadPipelineStages } from './custom-fields'
import {
  bookingEnabled,
  cancelAiBooking,
  checkAvailability,
  confirmAiBooking,
  findCustomerBookings,
  getBusinessHoursSummary,
  rescheduleAiBooking,
} from './booking'
import { generateReply } from './generate'
import { formatClinicRoster, clinicSearchTool, getClinicDirectory } from '@/lib/clinic/directory'
import { buildSystemPrompt } from './defaults'
import { agendaModuleOn, loadVenue, venuePromptOptions, venueTools } from './venue'
import { buildHandoffSummary } from './handoff'
import { logAiUsage } from './usage'
import { latestUserMessage } from './query'
import { BOOKING_SLOT_BUTTON_PREFIX, slotButtonTitle } from './providers/shared'
import {
  engineMarkRead,
  engineSendText,
  engineSendMedia,
  engineSendInteractiveButtons,
} from '@/lib/flows/meta-send'
import type { InteractiveButton } from '@/lib/whatsapp/meta-api'
import type { ProductCardMetadata } from '@/types'
import type { ResolvedAttachment } from './types'
import { checkRateLimit, RATE_LIMITS } from '@/lib/rate-limit'
import { HANDOFF_FAREWELL, notifyTeamOfHandoff, summarizeHandoff, withHandoffReason } from './handoff-notify'
import { assignChatWithoutAi, autoAssignConversation, withChannel } from '@/lib/assignment/server'
import { applyQualificationCapture, loadQualificationContext, qualificationPrompt } from './qualification-server'
import { formatQualificationBlock } from './qualification'
import { productCardCaption } from './whatsapp-format'
import { conversationOfferPrompt } from '@/lib/instagram/offers'
import { linkPromptForConversation } from '@/lib/instagram/links'
import { MESSENGER_PLACEHOLDER_NAME } from '@/lib/messenger/placeholder'
import { humanTookOver } from './human-takeover'

// Pending reply-delay timers, keyed by conversation. In-process only —
// doesn't survive a restart and doesn't coordinate across replicas, which
// is fine for the single-instance Dokploy deployment this targets but is
// worth knowing if that ever changes. A conversation only ever has one
// entry: while it's set, further inbounds during the wait are folded into
// the pending fire instead of scheduling their own timer (see the
// `pendingReplyTimers.has` check above).
const pendingReplyTimers = new Map<string, ReturnType<typeof setTimeout>>()

function scheduleDelayedReply(conversationId: string, waitMs: number, args: DispatchArgs): void {
  const timer = setTimeout(() => {
    pendingReplyTimers.delete(conversationId)
    void dispatchInboundToAiReply(args)
  }, waitMs)
  pendingReplyTimers.set(conversationId, timer)
}

interface DispatchArgs {
  /** Tenancy key — drives config, contact, and whatsapp_config lookups. */
  accountId: string
  conversationId: string
  contactId: string
  /** The account's WhatsApp config owner, used for the outbound send's
   *  audit columns (mirrors how the flow runner passes it through). */
  configOwnerUserId: string
}

/**
 * AI auto-reply for a freshly-arrived inbound message.
 *
 * Invoked from the WhatsApp webhook's `after()` block, only when no
 * deterministic flow consumed the message (flows win). Mirrors the flow
 * runner's contract: it owns its try/catch and NEVER throws — a failing
 * or slow LLM call must not affect the webhook's 200 to Meta.
 *
 * Eligibility gates (any → silent no-op):
 *   - AI off / auto-reply disabled for the account
 *   - a human agent is assigned (they own the thread)
 *   - auto-reply was disabled for this conversation (prior handoff)
 *   - the per-conversation reply cap is reached
 *   - there's nothing to reply to
 *
 * The 24h WhatsApp session window is inherently open here — we're
 * reacting to a customer message that just landed — so no separate
 * window check is needed.
 */
export async function dispatchInboundToAiReply(
  args: DispatchArgs,
): Promise<void> {
  const { accountId, conversationId, contactId, configOwnerUserId } = args

  try {
    const db = supabaseAdmin()

    // The AI won't answer this chat: with automatic assignment set to
    // cover that (`assign_when_ai_off`), a teammate gets it instead.
    const handToTeam = () => assignChatWithoutAi(db, { accountId, conversationId, contactId })

    const config = await loadAiConfig(db, accountId)
    if (!config || !config.autoReplyEnabled) {
      await handToTeam()
      return
    }

    // Deterministic, user-configured responders win over the LLM — the
    // caller already excludes messages a Flow consumed. Message-level
    // automations (`new_message_received` / `keyword_match`) are
    // dispatched independently for this same inbound and may send their
    // own reply, so if the account has any active one we stand down to
    // avoid double-texting the customer. (Relationship triggers like
    // `first_inbound_message` don't count — they're not per-message
    // auto-responders.)
    const { data: autoResponders } = await db
      .from('automations')
      .select('id')
      .eq('account_id', accountId)
      .eq('is_active', true)
      .in('trigger_type', ['new_message_received', 'keyword_match'])
      .limit(1)
    if (autoResponders && autoResponders.length > 0) {
      return
    }

    const { data: conv, error: convErr } = await db
      .from('conversations')
      .select('assigned_agent_id, ai_autoreply_disabled, ai_reply_count, last_ai_reply_at, channel')
      .eq('id', conversationId)
      .maybeSingle()
    if (convErr || !conv) {
      return
    }
    if (conv.assigned_agent_id) {
      return // a human owns this thread
    }
    if (conv.ai_autoreply_disabled) {
      await handToTeam()
      return // handed off / turned off here
    }
    // Cheap early-out; the authoritative cap check is the atomic claim
    // below (this read can race a concurrent inbound). Null cap = "sin
    // límite" (migration 057) — never early-out on it.
    if (
      config.autoReplyMaxPerConversation != null &&
      conv.ai_reply_count >= config.autoReplyMaxPerConversation
    ) {
      await handToTeam()
      return
    }

    // Reply delay (WhatsApp-only, migration 057): the bot waits
    // `replyDelaySeconds` after ITS OWN last reply before answering
    // again, so a burst of customer messages sent in that window gets
    // answered together on one call instead of one bot reply per
    // inbound. Anchored to `last_ai_reply_at` (not to this inbound), so
    // a message arriving mid-wait never pushes the wait out further —
    // it just rides the timer that's already running.
    if (config.replyDelaySeconds > 0) {
      if (pendingReplyTimers.has(conversationId)) {
        return // already queued for the pending fire
      }
      if (conv.last_ai_reply_at) {
        const waitMs =
          config.replyDelaySeconds * 1000 - (Date.now() - new Date(conv.last_ai_reply_at).getTime())
        if (waitMs > 0) {
          scheduleDelayedReply(conversationId, waitMs, args)
          return
        }
      }
    }

    const messages = await buildConversationContext(db, conversationId, {
      accountId,
      embeddingsApiKey: config.transcriptionApiKey ?? config.embeddingsApiKey,
    })
    if (messages.length === 0) {
      return
    }

    // A name is "on file" once it's a real, non-placeholder value — on
    // WhatsApp the contact is created with `name || phone` (see the
    // webhook's findOrCreateContact), so the phone-as-name fallback is the
    // signal that Meta never sent a profile name and nobody's captured one
    // since. Best-effort: any read failure just skips the ask.
    const { data: contactRow } = await db
      .from('contacts')
      .select('name, phone')
      .eq('id', contactId)
      .maybeSingle()
    const isInstagram = conv.channel === 'instagram'
    const isMessenger = conv.channel === 'messenger'
    // Only WhatsApp verifies the sender's phone; on Instagram/Messenger a
    // phone is whatever the customer typed. The verified phone lets the
    // customer manage the bookings made with it without a reference code.
    const trustedPhone = !conv.channel || conv.channel === 'whatsapp' ? contactRow?.phone || null : null
    // Instagram contacts (migration 078) start as "@username" when Meta
    // gives no profile name: that is a handle, not a name. Messenger
    // contacts (085) without a shared profile get a placeholder.
    const hasRealName =
      !!contactRow?.name &&
      contactRow.name !== contactRow.phone &&
      !(isInstagram && contactRow.name.startsWith('@')) &&
      !(isMessenger && contactRow.name === MESSENGER_PLACEHOLDER_NAME)
    // Module ai_qualification: name first (a WhatsApp profile name is
    // confirmed once), prequalification and guided selling.
    const qualificationCtx = contactRow ? await loadQualificationContext(db, accountId, contactId) : null
    const qualificationSetup = qualificationCtx
      ? qualificationPrompt(qualificationCtx, contactRow?.name, hasRealName)
      : null
    const needsCustomerName = !!contactRow && (qualificationSetup ? qualificationSetup.needsName : !hasRealName)

    // Account-wide throttle on the shared BYO key. The per-conversation
    // cap bounds one thread; this bounds a burst across many threads (a
    // marketing blast landing 200 replies at once) so we never run the
    // owner's key past the provider's rate limit. Over the limit → skip
    // the auto-reply; the inbound still sits in the inbox for a human.
    const acctLimit = checkRateLimit(
      `ai-autoreply:${accountId}`,
      RATE_LIMITS.aiAutoReplyAccount,
    )
    if (!acctLimit.success) {
      console.warn(
        `[ai auto-reply] account ${accountId} hit the per-account rate limit — skipping this inbound.`,
      )
      return
    }

    // The bot is about to answer: show the customer blue ticks and
    // "typing…" while the model thinks (Meta drops it on our reply).
    await engineMarkRead(db, { accountId, conversationId, typing: true })

    // Ground the reply in the account's knowledge base (best-effort).
    const [
      knowledge,
      knowledgeBases,
      attachmentRoster,
      hoursSaved,
      businessHoursSummary,
      customFieldRoster,
      leadStageRoster,
      clinic,
      venue,
      agendaOn,
      instagramOffer,
      instagramLink,
      customerMemory,
    ] = await Promise.all([
      retrieveKnowledge(db, accountId, config, latestUserMessage(messages)),
      getKnowledgeBaseRoster(db, accountId),
      getAttachmentRoster(db, accountId),
      bookingEnabled(db, accountId),
      getBusinessHoursSummary(db, accountId),
      getCustomFieldRoster(db, accountId),
      config.leadPipelineId
        ? getLeadPipelineStages(db, config.leadPipelineId)
        : Promise.resolve([]),
      // Clinic module: per-doctor agendas (null = one shared agenda).
      getClinicDirectory(db, accountId),
      // Restaurant/events modules: tables and halls (null while off).
      loadVenue(db, accountId),
      agendaModuleOn(db, accountId),
      // Module instagram_offers: the post the customer came from and its offer.
      isInstagram ? conversationOfferPrompt(db, accountId, conversationId) : Promise.resolve(null),
      // Module instagram_links: the campaign link the chat came from.
      isInstagram ? linkPromptForConversation(db, accountId, conversationId) : Promise.resolve(null),
      // Notes (authorizations, pending items) and upcoming bookings, so
      // nothing agreed earlier is forgotten.
      loadCustomerMemory(db, accountId, contactId),
    ])
    const bookingAvailable = hoursSaved && agendaOn
    const venueOn = !!(venue.restaurant || venue.events)
    const attachmentsEnabled = attachmentRoster.length > 0
    const customFieldNames = customFieldRoster.map((f) => f.field_name)
    // Never a "won" stage: only a person closes a sale (aiLeadStages).
    const leadStageNames = aiLeadStages(leadStageRoster).map((s) => s.name)

    const basePrompt = buildSystemPrompt({
      userPrompt: config.systemPrompt,
      mode: 'auto_reply',
      knowledge,
      knowledgeBases,
      toolAvailable: true,
      attachmentsAvailable: attachmentsEnabled,
      attachmentNames: attachmentRoster.map((a) => a.name),
      bookingAvailable,
      businessHoursSummary,
      bookingManageAvailable: bookingAvailable || venueOn,
      clinicRoster: clinic ? formatClinicRoster(clinic) : null,
      clinicStaff: clinic?.staff,
      ...venuePromptOptions(venue),
      propertyPhotosAvailable: !!venue.realEstate,
      customerWhatsappPhone: contactRow?.phone || null,
      needsCustomerName,
      handoffOnMissingInfo: config.handoffOnMissingInfo,
      noteCaptureAvailable: true,
      customFieldNames,
      leadStageNames,
      sentimentCaptureAvailable: true,
      qualification: qualificationSetup?.options ?? null,
    })
    const systemPrompt = [
      basePrompt,
      ...(instagramOffer ? ['## Instagram post', instagramOffer] : []),
      ...(instagramLink ? ['## Instagram campaign link', instagramLink] : []),
      ...(customerMemory ? [customerMemory] : []),
    ].join('\n\n')

    // Property photos send_property_photos picked, sent before the text.
    const propertyPhotos: ResolvedAttachment[] = []
    const {
      text,
      handoff,
      handoffReason,
      usage,
      attachments,
      booking,
      customerName,
      note,
      customFields,
      leadStage,
      leadValue,
      sentiment,
      qualification: capturedQualification,
    } = await generateReply({
        config,
        systemPrompt,
        messages,
        knowledgeBases,
        searchKnowledgeBase: ({ query, knowledgeBaseName }) =>
          knowledgeBaseName
            ? retrieveKnowledgeFromKb(db, accountId, config, query, knowledgeBaseName)
            : Promise.resolve([]),
        searchAttachments: attachmentsEnabled
          ? ({ query }) => searchAttachments(db, accountId, query)
          : undefined,
        checkAvailability: bookingAvailable
          ? ({ date, time, professionalId, specialty, serviceId }) =>
              checkAvailability(db, accountId, date, time, 3, { directory: clinic, professionalId, specialty, serviceId })
          : undefined,
        clinicTool: bookingAvailable && clinic ? clinicSearchTool(clinic) : undefined,
        // Booking is written inside the tool call, not after the send, so
        // a rejected slot (taken / closed / past) or a failed insert
        // reaches the model while it can still say so to the customer.
        bookAppointment: bookingAvailable
          ? (appointment) =>
              confirmAiBooking(db, {
                accountId,
                contactId,
                conversationId,
                appointment,
                directory: clinic,
                properties: venue.realEstate?.properties ?? null,
              })
          : undefined,
        venueTools: venueTools(db, venue, { accountId, contactId, conversationId, write: true, photoSink: propertyPhotos }),
        manageAppointments:
          bookingAvailable || venueOn
          ? {
              find: ({ phone, reference }) =>
                findCustomerBookings(db, { accountId, contactId, phone, reference, trustedPhone, directory: clinic }),
              reschedule: (a) =>
                rescheduleAiBooking(db, {
                  accountId,
                  contactId,
                  conversationId,
                  ...a,
                  trustedPhone,
                  directory: clinic,
                  restaurant: venue.restaurant,
                }),
              cancel: (a) =>
                cancelAiBooking(db, { accountId, contactId, conversationId, ...a, trustedPhone, directory: clinic }),
            }
          : undefined,
        captureCustomerName: needsCustomerName,
        captureNote: true,
        customFieldNames: customFieldNames.length > 0 ? customFieldNames : undefined,
        leadStageNames: leadStageNames.length > 0 ? leadStageNames : undefined,
        captureSentiment: true,
        captureQualification: !!qualificationCtx,
      })
    const contactName = customerName || contactRow?.name || contactRow?.phone || 'Un cliente'

    // Persist a captured name right away, regardless of handoff — the
    // conversation should show the real name in the inbox even if the
    // model then bails to a human. Best-effort: never blocks the reply.
    if (customerName) {
      try {
        await db
          .from('contacts')
          .update({ name: customerName, updated_at: new Date().toISOString() })
          .eq('id', contactId)
      } catch (err) {
        console.error('[ai auto-reply] contact name update failed:', err)
      }
    }

    // Persist whatever the model captured this turn via add_note /
    // set_custom_field / set_lead_stage / set_sentiment — same
    // best-effort spirit as the customerName block above: none of these
    // ever block or undo the reply that's about to go out.
    if (note) {
      try {
        await db.from('contact_notes').insert({
          contact_id: contactId,
          account_id: accountId,
          user_id: null,
          note_text: note,
          source: 'ai',
        })
      } catch (err) {
        console.error('[ai auto-reply] note insert failed:', err)
      }
    }

    if (customFields && customFields.length > 0) {
      for (const captured of customFields) {
        const fieldId = customFieldRoster.find((f) => f.field_name === captured.field)?.id
        if (!fieldId) continue
        try {
          await db
            .from('contact_custom_values')
            .upsert(
              { contact_id: contactId, custom_field_id: fieldId, value: captured.value },
              { onConflict: 'contact_id,custom_field_id' },
            )
        } catch (err) {
          console.error('[ai auto-reply] custom field upsert failed:', err)
        }
      }
    }

    if (leadStage && config.leadPipelineId) {
      await applyLeadCapture(db, {
        accountId,
        contactId,
        conversationId,
        ownerUserId: configOwnerUserId,
        pipelineId: config.leadPipelineId,
        stageRoster: leadStageRoster,
        stage: leadStage,
        value: leadValue,
        title: customerName || contactRow?.name || contactRow?.phone || 'Lead',
        renameTitle: !!customerName,
      })
    }

    if (sentiment) {
      try {
        await db
          .from('contacts')
          .update({ ai_sentiment: sentiment, ai_sentiment_updated_at: new Date().toISOString() })
          .eq('id', contactId)
      } catch (err) {
        console.error('[ai auto-reply] sentiment update failed:', err)
      }
    }

    const qualification = qualificationCtx
      ? await applyQualificationCapture(db, {
          accountId,
          contactId,
          ctx: qualificationCtx,
          captured: capturedQualification,
          nameCaptured: !!customerName,
          contactName,
          channel: isInstagram ? 'Instagram' : isMessenger ? 'Messenger' : 'WhatsApp',
          handoff: handoff || !text,
        })
      : null

    // Record token spend on the account's BYO key. Fire-and-forget so it
    // never adds latency to the customer-facing send: `logAiUsage`
    // swallows its own errors, so the floating promise can't reject.
    // Logged regardless of handoff — the provider call happened either
    // way.
    void logAiUsage(db, {
      accountId,
      conversationId,
      mode: 'auto_reply',
      provider: config.provider,
      model: config.model,
      usage,
    })

    // A person may have taken the thread while the model was thinking:
    // the owner answered from the WhatsApp Business app (Coexistence
    // echo), from the Instagram app, or a teammate assigned/paused it in
    // the inbox. Never send on top of them.
    if (await humanTookOver(db, conversationId)) {
      return
    }

    if (handoff || !text) {
      // The model can't (or shouldn't) answer — stop auto-replying on
      // this thread and hand it to a human. We (a) pause the bot here
      // (sticky until re-enabled), (b) route the conversation to the
      // configured handoff agent — null leaves it in the shared queue —
      // and (c) leave a short internal note so whoever picks it up has
      // context. Assigning fires the `on_conversation_assigned` trigger,
      // which notifies the agent. The customer first gets a goodbye (the
      // model's own, or HANDOFF_FAREWELL) so they aren't left on read.
      try {
        await engineSendText({
          accountId,
          userId: configOwnerUserId,
          conversationId,
          contactId,
          text: text || HANDOFF_FAREWELL,
          aiGenerated: true,
        })
      } catch (err) {
        console.error('[ai auto-reply] handoff goodbye send failed:', err)
      }
      // An empty reply means the model had nothing to say: treat it as
      // missing information, not as the customer asking for a person.
      const reason = handoffReason ?? (text ? 'requested' : 'missing_info')
      const baseSummary = withHandoffReason(
        (await summarizeHandoff(config, messages, reason)) ??
          buildHandoffSummary({
            messages,
            replyCount: conv.ai_reply_count ?? 0,
          }),
        reason,
      )
      // The prequalification travels with the alert, so whoever takes
      // over knows who the customer is and what they want.
      const qualificationBlock = formatQualificationBlock(qualification, contactName)
      // Alerts say where the chat is: Instagram contacts have no phone,
      // so the name alone doesn't tell the team which inbox to open.
      const alertName = withChannel(contactName, conv.channel)
      const summary = qualificationBlock ? `${baseSummary}\n\n${qualificationBlock}` : baseSummary
      // Loud on purpose: "the bot handed off and I don't know why" is the
      // hardest thing to diagnose from the outside, and `reason` says
      // whether the model deliberately asked for a human (the sentinel)
      // or simply came back with nothing to send.
      console.log('[ai auto-reply] handing off to a human', {
        conversationId,
        reason: handoff ? 'model emitted the handoff sentinel' : 'model returned no text',
        handoffOnMissingInfo: config.handoffOnMissingInfo,
        replyCount: conv.ai_reply_count ?? 0,
      })
      // Also leave the handoff summary as a real note, so it shows up in
      // the contact sidebar's notes panel, not just the banner.
      try {
        await db.from('contact_notes').insert({
          contact_id: contactId,
          account_id: accountId,
          user_id: null,
          note_text: summary,
          source: 'ai',
        })
      } catch (err) {
        console.error('[ai auto-reply] handoff note insert failed:', err)
      }
      // With automatic assignment on (module `auto_assign`), the next
      // teammate in the rotation gets the chat and the summary.
      const assigned = conv.assigned_agent_id
        ? null
        : await autoAssignConversation(db, { accountId, conversationId, contactId, contactName: alertName, reason, summary })
      const update: Record<string, unknown> = {
        ai_autoreply_disabled: true,
        ai_handoff_summary: summary,
      }
      // Only set the assignee when a target is configured AND the thread
      // isn't already owned — never stomp an existing human assignment.
      if (!assigned && config.handoffAgentId && !conv.assigned_agent_id) {
        update.assigned_agent_id = config.handoffAgentId
      }
      await db.from('conversations').update(update).eq('id', conversationId)
      await notifyTeamOfHandoff(db, {
        accountId,
        conversationId,
        contactId,
        contactName: alertName,
        summary,
        reason,
        assignedTo: assigned ? assigned.name : null,
      })
      return
    }

    // Atomically claim a reply slot: the cap check + increment happen in
    // one UPDATE, so concurrent inbounds can never overshoot the cap. If
    // another inbound just took the last slot, `claimed` is false and we
    // skip the send. (We consume a slot slightly before the send lands —
    // fail-safe: under-reply rather than over-reply.)
    const { data: claimed, error: claimErr } = await db.rpc(
      'claim_ai_reply_slot',
      {
        conversation_id: conversationId,
        max_replies: config.autoReplyMaxPerConversation,
      },
    )
    if (claimErr) {
      // A real error here (vs. losing the cap race) is almost always a
      // deploy issue — e.g. `claim_ai_reply_slot` not EXECUTE-able by the
      // service role, or the migration not applied. Log it loudly: a
      // silent return makes "auto-reply never fires" undiagnosable.
      console.error('[ai auto-reply] claim_ai_reply_slot failed:', claimErr)
      return
    }
    if (claimed !== true) return // lost the per-conversation cap race

    // Dispatch any attachment(s) the model selected via send_attachment
    // before the text, so the picture lands first and the structured
    // detail reads as its description. Best-effort: a failed media send
    // never blocks the text. A catalog entry with a price goes as a
    // product card: a short caption (bold name and price) plus structured
    // metadata so the inbox thread renders the enriched card.
    for (const attachment of [...propertyPhotos, ...(attachments ?? [])]) {
      try {
        const isProduct = attachment.price != null
        const caption = isProduct
          ? productCardCaption(attachment.name, attachment.price, attachment.currency)
          : `*${attachment.name}*`
        const metadata: ProductCardMetadata | undefined = isProduct
          ? {
              kind: 'product_card',
              name: attachment.name,
              price: attachment.price,
              currency: attachment.currency,
              description: attachment.description,
            }
          : undefined
        await engineSendMedia({
          accountId,
          userId: configOwnerUserId,
          conversationId,
          contactId,
          kind: attachment.kind,
          link: attachment.mediaUrl,
          filename: attachment.filename,
          caption,
          metadata,
          aiGenerated: true,
        })
      } catch (err) {
        console.error('[ai auto-reply] attachment send failed:', err)
      }
    }
    // When the model offered real slots via check_availability, fold the
    // reply text into the interactive message body so the offer and the
    // tappable buttons land as one WhatsApp message, in the customer's own
    // language (the AI already wrote `text` in that language). Fall back
    // to a plain text send if the interactive send fails for any reason
    // (e.g. the model's reply exceeds WhatsApp's body length) so the
    // customer isn't left without a reply.
    // No slot buttons once the appointment is actually booked this turn —
    // check_availability ran first, so `offer` is set, but asking the
    // customer to pick again would contradict the confirmation.
    const offer = booking?.appointment ? undefined : booking?.offer
    let sentInteractive = false
    if (offer && offer.length > 0) {
      const buttons: InteractiveButton[] = offer
        .slice(0, 3)
        .map((slot, i) => ({ id: `${BOOKING_SLOT_BUTTON_PREFIX}${i}`, title: slotButtonTitle(slot, offer) }))
      try {
        await engineSendInteractiveButtons({
          accountId,
          userId: configOwnerUserId,
          conversationId,
          contactId,
          bodyText: text,
          buttons,
          aiGenerated: true,
        })
        sentInteractive = true
      } catch (err) {
        console.error('[ai auto-reply] booking offer send failed, falling back to text:', err)
      }
    }
    if (!sentInteractive) {
      try {
        await engineSendText({
          accountId,
          userId: configOwnerUserId,
          conversationId,
          contactId,
          text,
          aiGenerated: true,
        })
      } catch (err) {
        // The claimed slot never turned into a delivered message — give it
        // back so a transient send failure (or a bug like the BSUID `to`
        // rejection) doesn't permanently cap this conversation's auto-reply
        // budget. Best-effort: if the release itself fails we just under-
        // reply on a later inbound instead of crashing here.
        console.error('[ai auto-reply] text send failed, releasing claimed reply slot:', err)
        try {
          await db.rpc('release_ai_reply_slot', { conversation_id: conversationId })
        } catch (releaseErr) {
          console.error('[ai auto-reply] release_ai_reply_slot failed:', releaseErr)
        }
        return
      }
    }

    // Anchor for the next reply-delay wait (see the check near the top of
    // this function) — best-effort, never blocks the reply that already
    // landed.
    try {
      await db
        .from('conversations')
        .update({ last_ai_reply_at: new Date().toISOString() })
        .eq('id', conversationId)
    } catch (err) {
      console.error('[ai auto-reply] last_ai_reply_at update failed:', err)
    }

  } catch (err) {
    console.error('[ai auto-reply] dispatch failed:', err)
  }
}
