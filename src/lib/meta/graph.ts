// ============================================================
// Shared Meta Graph API settings (Instagram, Messenger and WhatsApp). The version comes from META_GRAPH_VERSION so it can be
// moved forward without a code change; v27.0 is the current version
// (Graph API changelog, 2026-11-04).
// ============================================================

export const DEFAULT_META_GRAPH_VERSION = 'v27.0'

/** "v27.0"; accepts "27", "27.0" or "v27.0" in the env var. */
export function metaGraphVersion(raw: string | undefined = process.env.META_GRAPH_VERSION): string {
  const v = raw?.trim()
  if (!v) return DEFAULT_META_GRAPH_VERSION
  const m = /^v?(\d{1,3})(?:\.(\d{1,2}))?$/.exec(v)
  if (!m) return DEFAULT_META_GRAPH_VERSION
  return `v${m[1]}.${m[2] ?? '0'}`
}

/**
 * WhatsApp's version: WHATSAPP_GRAPH_VERSION, else META_GRAPH_VERSION, else
 * v27.0. WhatsApp moved from a fixed v21.0 (sunset 2027-01-21) on 2026-11-29;
 * WHATSAPP_GRAPH_VERSION=v21.0 rolls back WhatsApp alone, without touching
 * Instagram or Messenger.
 */
export function whatsappGraphVersion(env: Record<string, string | undefined> = process.env): string {
  return metaGraphVersion(env.WHATSAPP_GRAPH_VERSION?.trim() || env.META_GRAPH_VERSION)
}
