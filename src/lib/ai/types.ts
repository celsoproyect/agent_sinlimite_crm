import type { Qualification } from './qualification'
// ============================================================
// Shared types for the AI reply assistant (bring-your-own-key).
//
// One small provider-agnostic surface so the inbox draft route and the
// inbound auto-reply bot both talk to `generateReply` without caring
// whether the account is on OpenAI or Anthropic.
// ============================================================

export type AiProvider = 'openai' | 'anthropic'

/**
 * Account AI setup, decrypted and ready to use. Produced by
 * `loadAiConfig` — `apiKey` is the plaintext BYO provider key
 * (stored AES-256-GCM-encrypted at rest).
 */
export interface AiConfig {
  provider: AiProvider
  model: string
  apiKey: string
  /** Whose key `apiKey` is: the account's own (set by a super admin) or
   *  the platform's (migration 072). Absent in hand-built test configs. */
  keySource?: 'own' | 'platform'
  systemPrompt: string | null
  isActive: boolean
  autoReplyEnabled: boolean
  /** Null = "sin límite" — no per-conversation reply cap. */
  autoReplyMaxPerConversation: number | null
  /** Seconds the bot waits after its OWN last reply before answering
   *  again, so a burst of customer messages in that window is answered
   *  once instead of one reply per inbound. 0 = reply immediately
   *  (today's behaviour). WhatsApp auto-reply only. */
  replyDelaySeconds: number
  /** Sampling temperature (0-2) passed straight through to the
   *  provider's request body. */
  temperature: number
  /** Where auto-reply hands a conversation off when the model bails: an
   *  agent's `auth.users.id`, or null to leave it unassigned (drop into
   *  the shared queue). */
  handoffAgentId: string | null
  /** Whether auto-reply should hand off when it lacks the information to
   *  answer confidently, in addition to always handing off for an upset
   *  customer or an explicit human request. Defaults to true (existing
   *  behaviour) for accounts that haven't touched the toggle. */
  handoffOnMissingInfo: boolean
  /** Pipeline the `set_lead_stage` tool files/advances leads into. The
   *  tool is only offered to the model when this is set. */
  leadPipelineId: string | null
  /** Optional OpenAI-compatible key for embeddings. When set, the
   *  knowledge base is embedded and semantic retrieval turns on; when
   *  null, retrieval falls back to lexical full-text search. */
  embeddingsApiKey: string | null
  /** Which OpenAI embeddings model to use (see lib/ai/models.ts) — always
   *  resolves to 1536 dims to match the `vector(1536)` column. */
  embeddingsModel: string
  /** OpenAI key for voice-note transcription (Whisper): the embeddings
   *  key, else the chat key when the provider is OpenAI (own or the
   *  platform's). Null = voice notes can't be transcribed. */
  transcriptionApiKey?: string | null
}

/**
 * One piece of a multimodal message. Provider-agnostic — each adapter
 * (openai.ts/anthropic.ts) translates these into its own native content
 * block shape when building the request body.
 */
export type ContentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; url: string }
  | { type: 'document_text'; title: string; text: string }

/** A single conversation turn in the shape both providers accept. */
export interface ChatMessage {
  role: 'user' | 'assistant'
  content: string | ContentPart[]
}

/** Customer mood as read by the `set_sentiment` tool. */
export type AiSentiment = 'positive' | 'neutral' | 'negative'

/** One custom field the model filled in via `set_custom_field`. */
export interface CapturedCustomField {
  field: string
  value: string
}

/** An attachment resolved by the `send_attachment` tool, ready to be
 *  dispatched via `engineSendMedia` after generation finishes. */
export interface ResolvedAttachment {
  name: string
  kind: 'image' | 'document'
  mediaUrl: string
  filename: string
  description?: string
  price?: number
  currency?: string
}

/** One open appointment slot, as computed by `check_availability` and
 *  (up to 3, WhatsApp's button cap) offered to the model to present. */
export interface TimeSlot {
  startsAt: string
  endsAt: string
  /** Clinic module: the doctor this slot is with. */
  professionalId?: string
  professionalName?: string
}

/** What `check_availability` found: open slots, plus — when the customer
 *  asked for a specific time — whether exactly that time is bookable. */
export interface AvailabilityResult {
  /** Set only when a specific time was asked for. */
  requested?: { date: string; time: string; available: boolean }
  /** Bookable slots, chronological. With a requested time: that slot first
   *  when it's free, then the open slots nearest to it (possibly on other
   *  days). Without one: the first open slots of the requested date, or of
   *  the next open days when that date is closed or full. */
  slots: TimeSlot[]
  /** Why nothing could be looked up (e.g. an unknown doctor), for the
   *  model to act on. */
  error?: string
  /** Set when the asked-for date is one of the business's holidays: the
   *  slots then fall on other days. */
  holiday?: { date: string; name?: string }
}

/** A confirmed appointment the model built via `book_appointment`, ready
 *  for auto-reply to insert into `bookings` after generation finishes —
 *  no DB write happens inside the provider adapters themselves. */
export interface BookingAppointment {
  startsAt: string
  endsAt: string
  service: string
  notes?: string
  /** Name and phone the customer gave for the appointment. The phone is
   *  how they find it again to change or cancel it. */
  customerName?: string
  customerPhone?: string
  /** "CITA-3F9A2C", set once the booking is saved. */
  reference?: string
  /** Clinic module: the doctor (id, or a name the engine resolves). */
  professionalId?: string
  professionalName?: string
  /** Clinic module (migration 067): the service it is for (id or name). */
  serviceId?: string
  /** Clinic module: the customer's health insurance (ARS) and affiliate
   *  number as they gave it, or "privado". */
  insurance?: string
  /** Real estate module (migration 077): the property a visit is for. */
  propertyId?: string
}

/** An existing appointment as `find_appointments` shows it to the model. */
export interface ManagedBooking {
  reference: string
  service: string
  startsAt: string
  endsAt: string
  /** Business-local date (YYYY-MM-DD) and HH:mm. */
  date: string
  time: string
  customerName: string | null
  /** Clinic module: the doctor's name. */
  professional?: string | null
  /** Migration 068: an agenda appointment, a restaurant table or an event. */
  kind?: 'appointment' | 'table' | 'event'
  /** Table reservations and events: people / guests. */
  partySize?: number
  /** Events: requested, quoted, deposit_paid, confirmed… */
  eventStatus?: string
}

/** What the model did with the booking tools this turn, if anything. */
export interface BookingOutcome {
  /** Slots offered via `check_availability`, to be sent as WhatsApp
   *  reply buttons. */
  offer?: TimeSlot[]
  /** An appointment confirmed via `book_appointment`. */
  appointment?: BookingAppointment
}

/**
 * Flatten a `ChatMessage.content` down to plain text, for call sites that
 * only need a string (knowledge-base query text, the handoff summary
 * quote). Non-text parts become a short bracketed marker rather than
 * being dropped silently, so e.g. an image-only customer turn still shows
 * up as *something* in a handoff note.
 */
export function contentToText(content: string | ContentPart[]): string {
  if (typeof content === 'string') return content
  return content
    .map((part) => {
      switch (part.type) {
        case 'text':
          return part.text
        case 'image':
          return '[imagen]'
        case 'document_text':
          return `[documento: ${part.title}]`
      }
    })
    .join(' ')
    .trim()
}

/**
 * Token counts for one provider call, normalized across OpenAI
 * (`prompt`/`completion`) and Anthropic (`input`/`output`). Null when
 * the provider didn't return usage. Logged to `ai_usage_log`.
 */
export interface AiUsage {
  promptTokens: number
  completionTokens: number
  totalTokens: number
}

/** Raw text + usage a provider adapter returns before handoff parsing. */
export interface ProviderResult {
  text: string
  usage: AiUsage | null
  /** Attachments the model selected via `send_attachment`, resolved but
   *  not yet sent — only auto-reply dispatches these. */
  attachments: ResolvedAttachment[]
  /** Set only when the booking tools were offered and the model used
   *  one of them this turn — only auto-reply dispatches these. */
  booking?: BookingOutcome
  /** Set only when the `set_customer_name` tool was offered and the model
   *  captured a name this turn — only auto-reply/widget-reply persist it
   *  onto the contact. */
  customerName?: string
  /** Set only when the `add_note` tool was offered and used this turn —
   *  only auto-reply/widget-reply persist it as a `contact_notes` row. */
  note?: string
  /** Set only when the `set_custom_field` tool was offered and used this
   *  turn (possibly multiple times) — only auto-reply/widget-reply persist
   *  these onto `contact_custom_values`. */
  customFields?: CapturedCustomField[]
  /** Set only when the `set_lead_stage` tool was offered and used this
   *  turn — only auto-reply persists this onto the account's `deals`. */
  leadStage?: string
  /** Deal amount the model passed alongside `set_lead_stage` — the price of
   *  what the customer is interested in. */
  leadValue?: LeadValue
  /** Set only when the `set_sentiment` tool was offered and used this
   *  turn — only auto-reply/widget-reply persist it onto the contact. */
  sentiment?: AiSentiment
  /** Set only when `save_qualification` was offered and used this turn
   *  (merged across calls) — auto-reply/widget-reply persist it. */
  qualification?: Qualification
}

/** A deal amount captured by `set_lead_stage`. */
export interface LeadValue {
  amount: number
  /** ISO 4217 code (e.g. DOP), when the model knew it. */
  currency?: string
}

/** Why the AI handed a chat to a person. */
export type HandoffReason = 'requested' | 'missing_info'

/** Outcome of a generation call. */
export interface GenerateResult {
  /** The reply text, with any handoff sentinel stripped. */
  text: string
  /** True when the model asked to hand off to a human (auto-reply mode). */
  handoff: boolean
  /** Why, when `handoff`: the customer asked for a person (or is upset),
   *  or the AI didn't have the answer. */
  handoffReason?: HandoffReason
  /** Provider token usage for this call, or null when unavailable. */
  usage: AiUsage | null
  /** Attachments the model selected via `send_attachment`, resolved but
   *  not yet sent — only auto-reply dispatches these. */
  attachments: ResolvedAttachment[]
  /** Set only when the booking tools were offered and the model used
   *  one of them this turn — only auto-reply dispatches these. */
  booking?: BookingOutcome
  /** Set only when the `set_customer_name` tool was offered and the model
   *  captured a name this turn — only auto-reply/widget-reply persist it
   *  onto the contact. */
  customerName?: string
  /** Set only when the `add_note` tool was offered and used this turn —
   *  only auto-reply/widget-reply persist it as a `contact_notes` row. */
  note?: string
  /** Set only when the `set_custom_field` tool was offered and used this
   *  turn (possibly multiple times) — only auto-reply/widget-reply persist
   *  these onto `contact_custom_values`. */
  customFields?: CapturedCustomField[]
  /** Set only when the `set_lead_stage` tool was offered and used this
   *  turn — only auto-reply persists this onto the account's `deals`. */
  leadStage?: string
  /** Deal amount the model passed alongside `set_lead_stage` — the price of
   *  what the customer is interested in. */
  leadValue?: LeadValue
  /** Set only when the `set_sentiment` tool was offered and used this
   *  turn — only auto-reply/widget-reply persist it onto the contact. */
  sentiment?: AiSentiment
  /** Set only when `save_qualification` was offered and used this turn
   *  (merged across calls) — auto-reply/widget-reply persist it. */
  qualification?: Qualification
}

/**
 * Typed error for every AI failure mode. `status` maps cleanly to an
 * HTTP response in the draft route; `code` lets the UI/tests branch
 * (invalid_key vs rate_limited vs timeout, etc.).
 */
export class AiError extends Error {
  readonly code: string
  readonly status: number
  /** The provider's own HTTP status, when the provider answered (400 =
   *  it refused the request itself, e.g. an image format it can't read). */
  readonly upstreamStatus?: number
  constructor(message: string, opts: { code?: string; status?: number; upstreamStatus?: number } = {}) {
    super(message)
    this.name = 'AiError'
    this.code = opts.code ?? 'ai_error'
    this.status = opts.status ?? 502
    this.upstreamStatus = opts.upstreamStatus
  }
}
