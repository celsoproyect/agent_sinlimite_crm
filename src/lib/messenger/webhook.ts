// ============================================================
// Messenger webhook payloads → plain events. Pure (no DB, no network)
// so the parsing is unit-tested; inbound.ts does the work.
//
// Meta sends `{ object: 'page', entry: [{ id, time, messaging: [...] }] }`
// where `entry.id` is the connected Page and each `messaging` item is one
// event: a message (or an echo of one the Page sent), a postback, a
// referral (m.me link, ad), a read watermark or a delivery.
// ============================================================

export interface MessengerWebhookBody {
  object?: string
  entry?: MessengerWebhookEntry[]
}

export interface MessengerWebhookEntry {
  id: string
  time?: number
  messaging?: RawMessaging[]
}

interface RawAttachment {
  type?: string
  payload?: { url?: string; title?: string; sticker_id?: number; coordinates?: { lat?: number; long?: number } } | null
  title?: string
  url?: string
}

export interface MessengerReferral {
  ref?: string
  source?: string
  type?: string
  ad_id?: string
  ads_context_data?: { ad_title?: string; photo_url?: string; video_url?: string; post_id?: string }
}

interface RawMessaging {
  sender?: { id?: string }
  recipient?: { id?: string }
  timestamp?: number
  message?: {
    mid?: string
    text?: string
    is_echo?: boolean
    app_id?: number | string
    attachments?: RawAttachment[]
    quick_reply?: { payload?: string }
    reply_to?: { mid?: string }
    referral?: MessengerReferral
  }
  postback?: { mid?: string; title?: string; payload?: string; referral?: MessengerReferral }
  referral?: MessengerReferral
  read?: { watermark?: number }
}

export interface MessengerAttachment {
  type: string
  url: string | null
  title: string | null
  stickerId: number | null
  coordinates: { lat: number; long: number } | null
}

export type MessengerEvent =
  | {
      kind: 'message'
      psid: string
      mid: string
      timestamp: number
      text: string | null
      attachments: MessengerAttachment[]
      quickReplyPayload: string | null
      replyToMid: string | null
      referral: MessengerReferral | null
    }
  | { kind: 'postback'; psid: string; mid: string; timestamp: number; title: string; payload: string; referral: MessengerReferral | null }
  | {
      kind: 'echo'
      psid: string
      mid: string
      timestamp: number
      text: string | null
      attachments: MessengerAttachment[]
      /** The app that sent it; null = typed by a person in Meta Business Suite / the Page inbox. */
      appId: string | null
    }
  | { kind: 'referral'; psid: string; timestamp: number; referral: MessengerReferral }
  | { kind: 'read'; psid: string; watermark: number }

function attachments(raw: RawAttachment[] | undefined): MessengerAttachment[] {
  return (raw ?? []).map((a) => {
    const c = a.payload?.coordinates
    return {
      type: a.type ?? 'unknown',
      url: a.payload?.url ?? a.url ?? null,
      title: a.payload?.title ?? a.title ?? null,
      stickerId: typeof a.payload?.sticker_id === 'number' ? a.payload.sticker_id : null,
      coordinates: c && typeof c.lat === 'number' && typeof c.long === 'number' ? { lat: c.lat, long: c.long } : null,
    }
  })
}

/** One entry's events, in order. Events from the Page to itself are dropped. */
export function parseMessengerEntry(entry: MessengerWebhookEntry): MessengerEvent[] {
  const out: MessengerEvent[] = []
  for (const m of entry.messaging ?? []) {
    const sender = m.sender?.id ?? ''
    const recipient = m.recipient?.id ?? ''
    const timestamp = typeof m.timestamp === 'number' ? m.timestamp : Date.now()
    if (m.message) {
      const msg = m.message
      if (!msg.mid) continue
      if (msg.is_echo) {
        // Echo: sender is the Page, recipient the customer.
        if (recipient && recipient !== entry.id) {
          out.push({
            kind: 'echo',
            psid: recipient,
            mid: msg.mid,
            timestamp,
            text: msg.text ?? null,
            attachments: attachments(msg.attachments),
            appId: msg.app_id != null ? String(msg.app_id) : null,
          })
        }
        continue
      }
      if (!sender || sender === entry.id) continue
      out.push({
        kind: 'message',
        psid: sender,
        mid: msg.mid,
        timestamp,
        text: msg.text?.trim() ? msg.text : null,
        attachments: attachments(msg.attachments),
        quickReplyPayload: msg.quick_reply?.payload ?? null,
        replyToMid: msg.reply_to?.mid ?? null,
        referral: msg.referral ?? null,
      })
      continue
    }
    if (!sender || sender === entry.id) continue
    if (m.postback) {
      out.push({
        kind: 'postback',
        psid: sender,
        mid: m.postback.mid || `postback-${sender}-${timestamp}`,
        timestamp,
        title: m.postback.title ?? m.postback.payload ?? '',
        payload: m.postback.payload ?? '',
        referral: m.postback.referral ?? null,
      })
    } else if (m.referral) {
      out.push({ kind: 'referral', psid: sender, timestamp, referral: m.referral })
    } else if (typeof m.read?.watermark === 'number') {
      out.push({ kind: 'read', psid: sender, watermark: m.read.watermark })
    }
  }
  return out
}

/** Where the customer came from, kept on `conversations.source`. */
export interface MessengerSource {
  type: 'ad' | 'link'
  id?: string | null
  title?: string | null
  url?: string | null
  ref?: string | null
  at: string
}

export function messengerReferralSource(ref: MessengerReferral, at: string): MessengerSource {
  const ad = ref.ads_context_data
  if (ref.source === 'ADS' || ref.ad_id || ad) {
    return { type: 'ad', id: ref.ad_id ?? ad?.post_id ?? null, title: ad?.ad_title ?? null, url: ad?.photo_url ?? ad?.video_url ?? null, ref: ref.ref ?? null, at }
  }
  return { type: 'link', ref: ref.ref ?? null, at }
}

const MEDIA_TYPES: Record<string, 'image' | 'video' | 'audio' | 'document'> = {
  image: 'image',
  video: 'video',
  audio: 'audio',
  file: 'document',
}

export interface MessengerInboundPart {
  /** Meta's mid, suffixed for the 2nd+ part of a multi-attachment message. */
  mid: string
  contentType: 'text' | 'image' | 'video' | 'audio' | 'document' | 'interactive'
  contentText: string | null
  /** Meta CDN URL (expires); mirrored into storage before saving. */
  mediaUrl: string | null
  interactiveReplyId: string | null
}

/**
 * What a customer event becomes in the inbox: one row per attachment
 * (the text rides on the first), with a short Spanish note for what the
 * agent can't see (a sticker's like, a location, a shared link, an ad).
 */
export function describeMessengerEvent(
  event: Extract<MessengerEvent, { kind: 'message' | 'postback' }>,
): { parts: MessengerInboundPart[]; source: MessengerSource | null } {
  const at = new Date(event.timestamp).toISOString()
  if (event.kind === 'postback') {
    return {
      parts: [{ mid: event.mid, contentType: 'interactive', contentText: event.title, mediaUrl: null, interactiveReplyId: event.payload || null }],
      source: event.referral ? messengerReferralSource(event.referral, at) : null,
    }
  }
  const source = event.referral ? messengerReferralSource(event.referral, at) : null
  const notes: string[] = []
  const media: { type: MessengerInboundPart['contentType']; url: string }[] = []
  for (const a of event.attachments) {
    if (a.stickerId === 369239263222822 || a.stickerId === 369239343222814 || a.stickerId === 369239383222810) {
      notes.push('[Envió un 👍]')
    } else if (a.type === 'location' && a.coordinates) {
      notes.push(`[Compartió una ubicación: ${a.coordinates.lat}, ${a.coordinates.long}]`)
    } else if (a.type === 'fallback' || a.type === 'template') {
      notes.push(a.title ? `[Compartió un enlace: «${a.title.slice(0, 200)}»]` : '[Compartió un enlace]')
    } else if (MEDIA_TYPES[a.type] && a.url) {
      media.push({ type: MEDIA_TYPES[a.type], url: a.url })
    }
  }
  if (source?.type === 'ad') notes.unshift(source.title ? `[Llegó desde el anuncio «${source.title}»]` : '[Llegó desde un anuncio]')

  const text = [notes.join(' '), event.text ?? ''].filter(Boolean).join(' ').trim() || null
  const parts: MessengerInboundPart[] = []
  if (event.quickReplyPayload) {
    parts.push({ mid: event.mid, contentType: 'interactive', contentText: text, mediaUrl: null, interactiveReplyId: event.quickReplyPayload })
  } else if (media.length === 0) {
    if (text) parts.push({ mid: event.mid, contentType: 'text', contentText: text, mediaUrl: null, interactiveReplyId: null })
  } else {
    media.forEach((m, i) => {
      parts.push({
        mid: i === 0 ? event.mid : `${event.mid}#${i}`,
        contentType: m.type,
        contentText: i === 0 ? text : null,
        mediaUrl: m.url,
        interactiveReplyId: null,
      })
    })
  }
  return { parts, source }
}

/** True when an echo is one of ours (sent through this app), not a person typing in Meta's inbox. */
export function isOwnAppEcho(appId: string | null, ourAppId: string | undefined = process.env.META_APP_ID): boolean {
  return !!appId && !!ourAppId && appId === ourAppId
}
