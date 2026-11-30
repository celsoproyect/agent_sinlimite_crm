import type { SupabaseClient } from '@supabase/supabase-js'
import { isProxiedMediaUrl } from '@/lib/media/blob-cache'
import { getMediaUrl, downloadMedia } from '@/lib/whatsapp/meta-api'
import { whatsappAccessToken } from '@/lib/whatsapp/app-config'
import { isDeliverableUrl } from '@/lib/webhooks/ssrf'

// ============================================================
// Server-side resolution of a `messages.media_url` to raw bytes, for the
// AI context builder. A `media_url` is one of two things (see
// blob-cache.ts, the browser-side equivalent of this same split):
//
//   - a public `chat-media` bucket URL (mirrored inbound, or anything we
//     sent) — a plain fetch gets the bytes, no WhatsApp credentials
//     needed.
//   - our own auth-gated proxy pointer, `/api/whatsapp/media/<mediaId>`
//     (mirror disabled/failed) — Meta only hands the bytes to a request
//     carrying the account's access token, so this re-derives a fresh
//     download URL via `getMediaUrl` and fetches through `downloadMedia`,
//     the same two calls the proxy route itself makes.
//
// Best-effort: returns null on any failure rather than throwing, so a
// stale/expired proxy pointer degrades the one message to a placeholder
// instead of failing the whole AI reply.
//
// SSRF guard: `media_url` can carry any link (a Meta/Instagram CDN
// fallback, a flow's media link), so the plain fetch only goes to
// http(s) URLs whose host resolves to public addresses (`isDeliverableUrl`,
// the outbound-webhook guard). Our own Supabase origin is trusted as is
// (it may sit on a private network in a self-hosted deploy). Redirects
// are followed by hand, each hop re-checked, and the download is capped
// in time and size.
// ============================================================

const PROXY_PREFIX = '/api/whatsapp/media/'

/** Whisper's own cap; the chat-media bucket stops at 16 MB anyway. */
export const MEDIA_FETCH_MAX_BYTES = 25 * 1024 * 1024
const MEDIA_FETCH_TIMEOUT_MS = 20_000
const MEDIA_FETCH_MAX_REDIRECTS = 3

function supabaseOrigin(): string | null {
  const raw = process.env.NEXT_PUBLIC_SUPABASE_URL
  if (!raw) return null
  try {
    return new URL(raw).origin
  } catch {
    return null
  }
}

/** Whether the AI may fetch this media URL server-side. */
export async function isFetchableMediaUrl(rawUrl: string): Promise<boolean> {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return false
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false
  if (url.username || url.password) return false
  if (url.origin === supabaseOrigin()) return true
  return isDeliverableUrl(url.toString())
}

/** Read a response body, giving up past `maxBytes`. */
async function readCapped(res: Response, maxBytes: number): Promise<Buffer | null> {
  const declared = Number(res.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) return null
  if (!res.body) return Buffer.alloc(0)
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks)
}

/** Guarded fetch of a public media URL (see the SSRF note above). */
export async function fetchPublicMedia(
  rawUrl: string,
  { maxBytes = MEDIA_FETCH_MAX_BYTES, timeoutMs = MEDIA_FETCH_TIMEOUT_MS } = {},
): Promise<MediaBytes | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    let current = rawUrl
    for (let hop = 0; hop <= MEDIA_FETCH_MAX_REDIRECTS; hop++) {
      if (!(await isFetchableMediaUrl(current))) return null
      const res = await fetch(current, { redirect: 'manual', signal: controller.signal })
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location')
        if (!location) return null
        current = new URL(location, current).toString()
        continue
      }
      if (!res.ok) return null
      const buffer = await readCapped(res, maxBytes)
      if (!buffer) return null
      return {
        buffer,
        contentType: res.headers.get('content-type') ?? 'application/octet-stream',
      }
    }
    return null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export interface MediaBytes {
  buffer: Buffer
  contentType: string
}

export async function resolveMediaBytes(
  db: SupabaseClient,
  accountId: string,
  mediaUrl: string,
): Promise<MediaBytes | null> {
  if (!isProxiedMediaUrl(mediaUrl)) return fetchPublicMedia(mediaUrl)

  const mediaId = mediaUrl.slice(PROXY_PREFIX.length)
  if (!mediaId) return null

  try {
    const { data: config } = await db
      .from('whatsapp_config')
      .select('access_token, phone_number_id')
      .eq('account_id', accountId)
      .maybeSingle()
    if (!config?.access_token) return null
    const accessToken = whatsappAccessToken(config)

    const mediaInfo = await getMediaUrl({ mediaId, accessToken })
    const { buffer, contentType } = await downloadMedia({
      downloadUrl: mediaInfo.url,
      accessToken,
    })
    return { buffer, contentType: contentType || mediaInfo.mimeType || 'application/octet-stream' }
  } catch {
    return null
  }
}
