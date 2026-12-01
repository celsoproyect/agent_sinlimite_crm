import type { Qualification } from './qualification'
import { toWhatsAppFormatting } from './whatsapp-format'
import {
  AiError,
  type AiConfig,
  type AiSentiment,
  type AiUsage,
  type BookingOutcome,
  type LeadValue,
  type CapturedCustomField,
  type ChatMessage,
  type GenerateResult,
  type ResolvedAttachment,
} from './types'
import { HANDOFF_MISSING_INFO_SENTINEL, HANDOFF_SENTINEL, aiRequestTimeoutMs } from './defaults'
import { generateOpenAi } from './providers/openai'
import { generateAnthropic } from './providers/anthropic'
import type { AttachmentSearchTool, BookingSearchTool, KnowledgeSearchTool } from './providers/shared'
import type { KnowledgeBaseSummary } from './knowledge'

export interface GenerateArgs {
  config: AiConfig
  /** Fully-built system prompt (see `buildSystemPrompt`). */
  systemPrompt: string
  /** Recent conversation turns, oldest first. */
  messages: ChatMessage[]
  /** The account's knowledge-base collections — required alongside
   *  `searchKnowledgeBase` to enable the `search_knowledge_base` tool.
   *  Omit either to run tool-free, as before. */
  knowledgeBases?: KnowledgeBaseSummary[]
  /** Runs a targeted KB search for the model's tool call (normally a
   *  thin wrapper around `retrieveKnowledgeFromKb`). */
  searchKnowledgeBase?: KnowledgeSearchTool['execute']
  /** Runs a catalog lookup for the model's `send_attachment` tool call.
   *  Omit to run without the tool. */
  searchAttachments?: AttachmentSearchTool['execute']
  /** Runs the availability lookup for the model's `check_availability`
   *  tool call, enabling both booking tools. Omit to run without them. */
  checkAvailability?: BookingSearchTool['execute']
  /** Writes the booking for the model's `book_appointment` tool call and
   *  returns the real outcome, so the model can tell the customer the
   *  truth in the same turn. Omit (as the Playground does) to have the
   *  tool acknowledge without touching the agenda. */
  bookAppointment?: BookingSearchTool['create']
  /** Executors for `find_appointments` / `reschedule_appointment` /
   *  `cancel_appointment`. Omit to run without them. */
  manageAppointments?: BookingSearchTool['manage']
  /** Clinic module: searches the doctors for `find_professionals` and
   *  adds the doctor/specialty arguments to the booking tools. Omit for
   *  businesses with a single shared agenda. */
  clinicTool?: BookingSearchTool['clinic']
  /** Restaurant/events modules: the table and hall tools. Work with or
   *  without `checkAvailability`. */
  venueTools?: BookingSearchTool['venue']
  /** True to expose the `set_customer_name` tool — the caller decides
   *  this (typically "the contact has no real name on file yet"). No
   *  executor needed: the adapter only validates and reports the name. */
  captureCustomerName?: boolean
  /** True to expose the `add_note` tool. No executor needed. */
  captureNote?: boolean
  /** Names of the account's custom fields — present to expose
   *  `set_custom_field`, constrained to this exact list. No executor
   *  needed. */
  customFieldNames?: string[]
  /** Names of the configured lead pipeline's stages — present to expose
   *  `set_lead_stage`, constrained to this exact list. No executor
   *  needed. */
  leadStageNames?: string[]
  /** True to expose the `set_sentiment` tool. No executor needed. */
  captureSentiment?: boolean
  /** True to expose `save_qualification` (module `ai_qualification`). */
  captureQualification?: boolean
}

/**
 * Generate the next reply from the account's configured provider.
 * Dispatches to the right adapter, then parses the handoff sentinel out
 * of the raw text. Throws `AiError` on any provider/network failure.
 */
export async function generateReply(args: GenerateArgs): Promise<GenerateResult> {
  const {
    config,
    systemPrompt,
    messages,
    knowledgeBases,
    searchKnowledgeBase,
    searchAttachments,
    checkAvailability,
    bookAppointment,
    manageAppointments,
    clinicTool,
    venueTools,
    captureCustomerName,
    captureNote,
    customFieldNames,
    leadStageNames,
    captureSentiment,
    captureQualification,
  } = args
  const timeoutMs = aiRequestTimeoutMs()
  const knowledge: KnowledgeSearchTool | undefined =
    knowledgeBases && knowledgeBases.length > 0 && searchKnowledgeBase
      ? { knowledgeBases, execute: searchKnowledgeBase }
      : undefined
  const attachments: AttachmentSearchTool | undefined = searchAttachments
    ? { execute: searchAttachments }
    : undefined
  const hasVenue = !!(venueTools?.restaurant || venueTools?.events || venueTools?.realEstate)
  const booking: BookingSearchTool | undefined =
    checkAvailability || hasVenue
      ? {
          ...(checkAvailability ? { execute: checkAvailability, create: bookAppointment } : {}),
          manage: manageAppointments,
          ...(checkAvailability && clinicTool ? { clinic: clinicTool } : {}),
          ...(hasVenue ? { venue: venueTools } : {}),
        }
      : undefined
  const nameCapture = !!captureCustomerName
  const noteCapture = !!captureNote
  const sentimentCapture = !!captureSentiment
  const qualificationCapture = !!captureQualification
  const providerArgs = {
    apiKey: config.apiKey,
    model: config.model,
    systemPrompt,
    messages,
    timeoutMs,
    temperature: config.temperature,
    tools:
      knowledge ||
      attachments ||
      booking ||
      nameCapture ||
      noteCapture ||
      (customFieldNames && customFieldNames.length > 0) ||
      (leadStageNames && leadStageNames.length > 0) ||
      sentimentCapture ||
      qualificationCapture
        ? {
            knowledge,
            attachments,
            booking,
            nameCapture,
            noteCapture,
            customFieldNames,
            leadStageNames,
            sentimentCapture,
            qualificationCapture,
          }
        : undefined,
  }

  let result: {
    text: string
    usage: AiUsage | null
    attachments: ResolvedAttachment[]
    booking?: BookingOutcome
    customerName?: string
    note?: string
    customFields?: CapturedCustomField[]
    leadStage?: string
    leadValue?: LeadValue
    sentiment?: AiSentiment
    qualification?: Qualification
  }
  const callProvider = (args: typeof providerArgs) => {
    switch (config.provider) {
      case 'openai':
        return generateOpenAi(args)
      case 'anthropic':
        return generateAnthropic(args)
      default:
        throw new AiError(`Unsupported AI provider: ${config.provider}`, {
          code: 'unsupported_provider',
          status: 400,
        })
    }
  }
  try {
    result = await callProvider(providerArgs)
  } catch (err) {
    // The provider refused the request itself (400) and the history has
    // pictures: one it can't read (format, dead link) must never leave the
    // customer without an answer. Retry once with the pictures as text.
    if (!(err instanceof AiError) || err.upstreamStatus !== 400 || !hasImages(messages)) throw err
    console.warn('[ai generate] provider refused the request with images; retrying without them:', err.message)
    result = await callProvider({ ...providerArgs, messages: withoutImages(messages) })
  }

  return parseGeneration(
    result.text,
    result.usage,
    result.attachments,
    result.booking,
    result.customerName,
    result.note,
    result.customFields,
    result.leadStage,
    result.sentiment,
    result.leadValue,
    result.qualification,
  )
}

function hasImages(messages: ChatMessage[]): boolean {
  return messages.some((m) => typeof m.content !== 'string' && m.content.some((p) => p.type === 'image'))
}

/** The same turns with every image part replaced by a short text. */
export function withoutImages(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((m) =>
    typeof m.content === 'string'
      ? m
      : {
          ...m,
          content: m.content.map((p) =>
            p.type === 'image' ? { type: 'text' as const, text: '[imagen que no se pudo mostrar]' } : p,
          ),
        },
  )
}

/**
 * Split the raw model output into `{ text, handoff, usage, attachments,
 * booking, customerName, note, customFields, leadStage, sentiment }`. The
 * sentinel can appear alone or trailing a partial reply; either way we
 * treat the turn as a handoff and strip the marker from any remaining
 * text. The rest of the fields are passed straight through.
 */
export function parseGeneration(
  raw: string,
  usage: AiUsage | null = null,
  attachments: ResolvedAttachment[] = [],
  booking?: BookingOutcome,
  customerName?: string,
  note?: string,
  customFields?: CapturedCustomField[],
  leadStage?: string,
  sentiment?: AiSentiment,
  leadValue?: LeadValue,
  qualification?: Qualification,
): GenerateResult {
  const missingInfo = raw.includes(HANDOFF_MISSING_INFO_SENTINEL)
  const handoff = missingInfo || raw.includes(HANDOFF_SENTINEL)
  // Every channel speaks WhatsApp formatting (the widget and the inbox
  // render *bold*), so stray markdown is converted once, here.
  const text = toWhatsAppFormatting(
    raw.split(HANDOFF_MISSING_INFO_SENTINEL).join('').split(HANDOFF_SENTINEL).join('').trim(),
  )
  return {
    text,
    handoff,
    handoffReason: handoff ? (missingInfo ? 'missing_info' : 'requested') : undefined,
    usage,
    attachments,
    booking,
    customerName,
    note,
    customFields,
    leadStage,
    leadValue,
    sentiment,
    qualification,
  }
}
