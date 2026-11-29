// ============================================================
// Logging for Meta API and database errors that never carries message
// content. Meta's errors are reduced to status/code/subcode/fbtrace_id
// and their message; Supabase errors to code/message (their `details`
// and `hint` can echo the row that failed, message text included).
// ============================================================

export interface SafeErrorSummary {
  name?: string
  status?: number
  code?: number | string
  subcode?: number
  fbtrace_id?: string
  message?: string
}

const MAX_MESSAGE = 300

function clip(s: unknown): string | undefined {
  if (typeof s !== 'string' || !s) return undefined
  return s.length > MAX_MESSAGE ? `${s.slice(0, MAX_MESSAGE)}…` : s
}

export function safeErrorSummary(err: unknown): SafeErrorSummary {
  if (err == null) return {}
  if (typeof err === 'string') return { message: clip(err) }
  if (typeof err !== 'object') return { message: clip(String(err)) }
  const e = err as Record<string, unknown>
  const out: SafeErrorSummary = {}
  if (typeof e.name === 'string' && e.name !== 'Error') out.name = e.name
  if (typeof e.status === 'number') out.status = e.status
  if (typeof e.code === 'number' || typeof e.code === 'string') out.code = e.code
  if (typeof e.subcode === 'number') out.subcode = e.subcode
  if (typeof e.fbtraceId === 'string') out.fbtrace_id = e.fbtraceId
  const msg = clip(e.message)
  if (msg) out.message = msg
  return out
}

/** console.error with a content-free summary of the error. */
export function logMetaError(scope: string, what: string, err: unknown): void {
  console.error(`[${scope}] ${what}:`, JSON.stringify(safeErrorSummary(err)))
}

export function logMetaWarning(scope: string, what: string, err: unknown): void {
  console.warn(`[${scope}] ${what}:`, JSON.stringify(safeErrorSummary(err)))
}
