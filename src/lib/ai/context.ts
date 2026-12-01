import type { SupabaseClient } from '@supabase/supabase-js'
import type { ChatMessage, ContentPart } from './types'
import { aiContextCharBudget, aiContextMessageLimit } from './defaults'
import { resolveMediaBytes } from './media-resolve'
import { transcribeAudio } from './audio'
import { extractTextFromFile, resolveUploadExt } from './extract-text'
import { mediaFilename } from '@/lib/media/filename'
import { isProxiedMediaUrl } from '@/lib/media/blob-cache'
import type { ContentType } from '@/types'

// Only the last few media items get resolved to real content (image
// bytes/URL, a Whisper transcript, extracted document text) — older ones
// fall back to a cheap text placeholder. Bounds both latency (each real
// resolution is a network call, sometimes two) and cost (every audio
// resolution is a billed Whisper call) regardless of how chatty the
// customer's media history is.
const MAX_RESOLVED_IMAGES = 3
const MAX_RESOLVED_AUDIO_OR_DOCUMENT = 1

// Extracted document text is capped, mirroring the spirit of knowledge-base
// chunking — a full spreadsheet dump would otherwise dominate the context
// window for one message.
const MAX_DOCUMENT_TEXT_CHARS = 4000

interface DbMessage {
  id: string
  sender_type: 'customer' | 'agent' | 'bot'
  content_text: string | null
  content_type: ContentType
  media_url: string | null
  media_type: string | null
  created_at: string
}

/**
 * Fetch the last N messages of a conversation and map them to the
 * provider-neutral chat shape. Customer messages become `user`; agent and
 * bot messages become `assistant`.
 *
 * Unlike the text-only original, every content type is included — images,
 * voice notes and documents are resolved into real model-readable content
 * (bounded by the caps above), and anything older or unsupported (video,
 * location, stickers-as-image beyond the cap, etc.) still shows up as a
 * short text placeholder rather than being silently dropped, so the model
 * at least knows a message happened there.
 *
 * `accountId` + `embeddingsApiKey` are needed for media resolution: a
 * proxied `media_url` requires the account's WhatsApp access token to
 * re-fetch from Meta, and audio transcription reuses the account's
 * embeddings key (no separate key — same precedent as embeddings.ts).
 *
 * Ordered oldest-first (chronological) so the transcript reads naturally
 * and the most recent customer message lands last.
 */
export async function buildConversationContext(
  db: SupabaseClient,
  conversationId: string,
  opts: {
    accountId: string
    embeddingsApiKey: string | null
    limit?: number
  },
): Promise<ChatMessage[]> {
  const { accountId, embeddingsApiKey } = opts
  const limit = opts.limit ?? aiContextMessageLimit()

  const rows = (await loadHistoryRows(db, conversationId, limit, aiContextCharBudget())).reverse()

  const imageIdx = new Set(
    rows
      // Only the customer's pictures are shown to the model. Our own sends
      // (catalog cards, property photos) are known to it by their caption,
      // and an old catalog image in a format the provider refuses (SVG
      // placeholders) used to fail the whole reply once the agent read the
      // full conversation.
      .map((r, i) => (r.content_type === 'image' && r.media_url && r.sender_type === 'customer' ? i : -1))
      .filter((i) => i >= 0)
      .slice(-MAX_RESOLVED_IMAGES),
  )
  const mediaIdx = new Set(
    rows
      .map((r, i) => ((r.content_type === 'audio' || r.content_type === 'document') && r.media_url ? i : -1))
      .filter((i) => i >= 0)
      .slice(-MAX_RESOLVED_AUDIO_OR_DOCUMENT),
  )

  const resolved = await Promise.all(
    rows.map((row, i) => resolveRow(db, accountId, embeddingsApiKey, row, imageIdx.has(i), mediaIdx.has(i))),
  )

  return resolved.filter((m): m is ChatMessage => m !== null).map(neutralizeCustomerMessage)
}

const HISTORY_PAGE = 500
/** Rough per-message overhead in the prompt (role, separators). */
const ROW_OVERHEAD_CHARS = 20

function rowChars(row: DbMessage): number {
  return (row.content_text?.length ?? 0) + ROW_OVERHEAD_CHARS
}

/**
 * The conversation newest-first: every message (or `limit` of them) until
 * the character budget is spent. Pages past Supabase's row cap; the
 * newest message is always kept. A failed later page keeps what was read.
 */
async function loadHistoryRows(
  db: SupabaseClient,
  conversationId: string,
  limit: number | null,
  budget: number,
): Promise<DbMessage[]> {
  const out: DbMessage[] = []
  let used = 0
  let before: string | null = null
  for (;;) {
    const want = limit == null ? HISTORY_PAGE : Math.min(HISTORY_PAGE, limit - out.length)
    if (want <= 0) break
    let query = db
      .from('messages')
      .select('id, sender_type, content_text, content_type, media_url, media_type, created_at')
      .eq('conversation_id', conversationId)
    if (before) query = query.lt('created_at', before)
    const { data, error } = await query.order('created_at', { ascending: false }).limit(want)
    if (error) {
      if (out.length === 0) throw error
      console.error('[ai context] older history page failed:', error)
      break
    }
    const page = (data ?? []) as DbMessage[]
    for (const row of page) {
      const size = rowChars(row)
      if (out.length > 0 && used + size > budget) return out
      out.push(row)
      used += size
    }
    if (page.length < want) break
    before = page[page.length - 1].created_at
  }
  return out
}

/**
 * Break up control sentinels ("[[HANDOFF]]") in text the customer wrote,
 * so a customer can't paste one into the conversation for the model to
 * echo back: "[[" becomes "[ [" and "]]" becomes "] ]". Only customer
 * turns are touched; the model's own output is parsed as before.
 */
export function neutralizeSentinels(text: string): string {
  return text.replace(/\[(?=\[)/g, '[ ').replace(/\](?=\])/g, '] ')
}

function neutralizeCustomerMessage(m: ChatMessage): ChatMessage {
  if (m.role !== 'user') return m
  if (typeof m.content === 'string') return { ...m, content: neutralizeSentinels(m.content) }
  return {
    ...m,
    content: m.content.map((part) =>
      part.type === 'text' || part.type === 'document_text' ? { ...part, text: neutralizeSentinels(part.text) } : part,
    ),
  }
}

async function resolveRow(
  db: SupabaseClient,
  accountId: string,
  embeddingsApiKey: string | null,
  row: DbMessage,
  resolveImage: boolean,
  resolveAudioOrDocument: boolean,
): Promise<ChatMessage | null> {
  const role: ChatMessage['role'] = row.sender_type === 'customer' ? 'user' : 'assistant'
  const caption = row.content_text?.trim() || null

  switch (row.content_type) {
    case 'text':
      return caption ? { role, content: caption } : null

    case 'image':
      if (!row.media_url) return caption ? { role, content: caption } : null
      if (role === 'assistant') return { role, content: placeholderWithCaption('[imagen enviada]', caption) }
      if (!resolveImage) return { role, content: placeholderWithCaption('[imagen anterior]', caption) }
      return { role, content: await buildImageParts(db, accountId, row.media_url, caption) }

    case 'audio': {
      if (!row.media_url) return null
      // A transcript cached by an earlier reply costs nothing: older voice
      // notes keep their words instead of a placeholder.
      if (!resolveAudioOrDocument) {
        const cached = row.content_text?.trim()
        return { role, content: cached ? `[nota de voz] ${cached}` : '[nota de voz anterior]' }
      }
      const transcript = await resolveAudioTranscript(db, accountId, embeddingsApiKey, row)
      return { role, content: transcript }
    }

    case 'document': {
      if (!row.media_url) return caption ? { role, content: caption } : null
      if (!resolveAudioOrDocument) {
        return { role, content: placeholderWithCaption(`[documento anterior: ${caption ?? 'sin nombre'}]`, null) }
      }
      return { role, content: await buildDocumentParts(db, accountId, row, caption) }
    }

    default:
      // video, location, reaction, interactive, template, ... — no
      // understanding for these yet; keep the turn as a placeholder so
      // the model at least sees something happened, rather than a silent
      // gap in the transcript.
      return caption ? { role, content: caption } : { role, content: `[mensaje de tipo ${row.content_type}]` }
  }
}

/** The only image formats OpenAI and Anthropic accept; anything else
 *  (SVG, HEIC, TIFF...) makes the provider refuse the whole request. */
export const VISION_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp'])
const VISION_IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp'])
const UNSUPPORTED_IMAGE_TEXT = '[el cliente envió una imagen en un formato que no se puede ver]'

/** A public image URL the model can read: a known image extension, or none
 *  at all (the provider's own check and the retry in generate.ts cover it). */
export function isVisionImageUrl(url: string): boolean {
  let path: string
  try {
    path = new URL(url).pathname
  } catch {
    return false
  }
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase()
  return !ext || VISION_IMAGE_EXTENSIONS.has(ext)
}

function placeholderWithCaption(placeholder: string, caption: string | null): string {
  return caption ? `${placeholder} ${caption}` : placeholder
}

async function buildImageParts(
  db: SupabaseClient,
  accountId: string,
  mediaUrl: string,
  caption: string | null,
): Promise<ContentPart[]> {
  const parts: ContentPart[] = []
  if (caption) parts.push({ type: 'text', text: caption })

  if (!isProxiedMediaUrl(mediaUrl)) {
    if (!isVisionImageUrl(mediaUrl)) {
      parts.push({ type: 'text', text: UNSUPPORTED_IMAGE_TEXT })
      return parts
    }
    parts.push({ type: 'image', url: mediaUrl })
    return parts
  }

  const bytes = await resolveMediaBytes(db, accountId, mediaUrl)
  if (!bytes) {
    parts.push({ type: 'text', text: '[el cliente envió una imagen que no se pudo cargar]' })
    return parts
  }
  if (!VISION_IMAGE_TYPES.has(bytes.contentType.split(';')[0].trim().toLowerCase())) {
    parts.push({ type: 'text', text: UNSUPPORTED_IMAGE_TEXT })
    return parts
  }
  const base64 = bytes.buffer.toString('base64')
  parts.push({ type: 'image', url: `data:${bytes.contentType};base64,${base64}` })
  return parts
}

async function resolveAudioTranscript(
  db: SupabaseClient,
  accountId: string,
  embeddingsApiKey: string | null,
  row: DbMessage,
): Promise<string> {
  // Audio never carries a caption (WhatsApp has no caption field for
  // voice notes), so content_text is always empty here — safe to use as
  // a transcript cache. Worth caching specifically because, unlike
  // document extraction, transcription is a billed API call.
  if (row.content_text?.trim()) return `[nota de voz] ${row.content_text.trim()}`
  if (!embeddingsApiKey) return '[el cliente envió una nota de voz que no se pudo transcribir]'

  const bytes = await resolveMediaBytes(db, accountId, row.media_url!)
  if (!bytes) return '[el cliente envió una nota de voz que no se pudo transcribir]'

  try {
    const text = (await transcribeAudio(embeddingsApiKey, bytes)).trim()
    if (!text) return '[el cliente envió una nota de voz que no se pudo transcribir]'
    void db
      .from('messages')
      .update({ content_text: text })
      .eq('id', row.id)
      .then(({ error: cacheErr }: { error: unknown }) => {
        if (cacheErr) console.error('[ai context] transcript cache write failed:', cacheErr)
      })
    return `[nota de voz] ${text}`
  } catch (err) {
    console.error('[ai context] transcription failed:', err)
    return '[el cliente envió una nota de voz que no se pudo transcribir]'
  }
}

async function buildDocumentParts(
  db: SupabaseClient,
  accountId: string,
  row: DbMessage,
  caption: string | null,
): Promise<ContentPart[]> {
  const parts: ContentPart[] = []
  if (caption) parts.push({ type: 'text', text: caption })

  const filename = mediaFilename(
    {
      content_type: row.content_type,
      content_text: row.content_text ?? undefined,
      media_url: row.media_url ?? undefined,
      media_type: row.media_type,
      created_at: row.created_at,
    },
    row.media_type,
  )
  const ext = resolveUploadExt(filename)
  if (!ext) {
    parts.push({ type: 'text', text: `[el cliente envió un documento (${filename}) en un formato no compatible]` })
    return parts
  }

  const bytes = await resolveMediaBytes(db, accountId, row.media_url!)
  if (!bytes) {
    parts.push({ type: 'text', text: `[el cliente envió un documento (${filename}) que no se pudo descargar]` })
    return parts
  }

  try {
    const text = (await extractTextFromFile(bytes.buffer, ext)).slice(0, MAX_DOCUMENT_TEXT_CHARS)
    if (!text.trim()) {
      parts.push({ type: 'text', text: `[el cliente envió un documento (${filename}) sin texto legible]` })
      return parts
    }
    parts.push({ type: 'document_text', title: filename, text })
    return parts
  } catch (err) {
    console.error('[ai context] document extraction failed:', err)
    parts.push({ type: 'text', text: `[el cliente envió un documento (${filename}) que no se pudo leer]` })
    return parts
  }
}
