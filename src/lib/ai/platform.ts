import type { SupabaseClient } from '@supabase/supabase-js'
import { decrypt } from '@/lib/whatsapp/encryption'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { businessLocalToInstant, businessToday } from '@/lib/business-timezone'
import { loadPlanSnapshot } from '@/lib/plans/server'
import type { AiProvider } from './types'
import { EMBEDDING_MODEL } from './embeddings'

// ============================================================
// Platform AI key (migration 072).
//
// The super admin pays for the AI and bills it inside the plan, so every
// account without its own key runs on this single platform config. The
// row lives in `platform_ai_config` (RLS on, no policies) and is read
// here with the service role only — it never reaches a client.
//
// `accounts.ai_monthly_limit` caps the AI replies an account can spend
// on the platform key per business month (NULL = no limit). Accounts on
// their own key are never capped: they pay their provider directly.
// ============================================================

export interface PlatformAiConfig {
  provider: AiProvider
  model: string
  apiKey: string
  embeddingsApiKey: string | null
  embeddingsModel: string
}

interface PlatformRow {
  provider: AiProvider
  model: string
  api_key: string
  embeddings_api_key: string | null
  embeddings_model: string | null
}

const CACHE_MS = 30_000
let cache: { at: number; value: PlatformAiConfig | null } | null = null

/** Drop the cached platform config (after the super admin saves it). */
export function clearPlatformAiCache(): void {
  cache = null
}

/** Postgres/PostgREST codes for "the table isn't there yet". */
function isMissingTable(code: string | undefined): boolean {
  return code === '42P01' || code === 'PGRST205'
}

/**
 * Raw platform row, still encrypted. Null when nothing is saved or
 * migration 072 hasn't run.
 */
export async function loadPlatformAiRow(): Promise<PlatformRow | null> {
  const { data, error } = await supabaseAdmin()
    .from('platform_ai_config')
    .select('provider, model, api_key, embeddings_api_key, embeddings_model')
    .eq('id', true)
    .maybeSingle()
  if (error) {
    if (!isMissingTable(error.code)) {
      console.error('[ai platform] load failed:', error.message)
    }
    return null
  }
  return (data as PlatformRow | null) ?? null
}

/**
 * The decrypted platform config, cached for 30s per server process.
 * Never throws: a missing table, a missing row or an undecryptable key
 * all mean "no platform AI", and callers treat that as "not configured".
 */
export async function loadPlatformAiConfig(): Promise<PlatformAiConfig | null> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value
  let value: PlatformAiConfig | null = null
  try {
    const row = await loadPlatformAiRow()
    if (row?.api_key) {
      let embeddingsApiKey: string | null = null
      if (row.embeddings_api_key) {
        try {
          embeddingsApiKey = decrypt(row.embeddings_api_key)
        } catch {
          console.error(
            '[ai platform] embeddings key could not be decrypted — check ENCRYPTION_KEY.',
          )
        }
      }
      value = {
        provider: row.provider,
        model: row.model,
        apiKey: decrypt(row.api_key),
        embeddingsApiKey,
        embeddingsModel: row.embeddings_model || EMBEDDING_MODEL,
      }
    }
  } catch (err) {
    console.error(
      '[ai platform] key could not be decrypted — check ENCRYPTION_KEY:',
      err instanceof Error ? err.message : err,
    )
    value = null
  }
  cache = { at: Date.now(), value }
  return value
}

/** First instant of the current business month (Santo Domingo). */
export function businessMonthStart(now: Date = new Date()): Date {
  const today = businessToday(now)
  return businessLocalToInstant(`${today.slice(0, 7)}-01`, '00:00')
}

/**
 * AI replies (logged LLM runs) the account spent this business month,
 * or null when the count could not be read (after one retry). Callers
 * that enforce a cap must treat null as "unknown", never as zero.
 */
export async function tryCountAiRunsThisMonth(
  db: SupabaseClient,
  accountId: string,
  now: Date = new Date(),
): Promise<number | null> {
  const since = businessMonthStart(now).toISOString()
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const { count, error } = await db
        .from('ai_usage_log')
        .select('id', { count: 'exact', head: true })
        .eq('account_id', accountId)
        .gte('created_at', since)
      if (!error) return count ?? 0
      console.error(`[ai platform] usage count failed (attempt ${attempt}):`, error.message)
    } catch (err) {
      console.error(
        `[ai platform] usage count threw (attempt ${attempt}):`,
        err instanceof Error ? err.message : err,
      )
    }
  }
  return null
}

/**
 * AI replies the account spent this business month, for display (usage
 * bars, super admin). 0 when the count can't be read; enforcement goes
 * through `loadAiQuota`, which fails closed instead.
 */
export async function countAiRunsThisMonth(
  db: SupabaseClient,
  accountId: string,
  now: Date = new Date(),
): Promise<number> {
  return (await tryCountAiRunsThisMonth(db, accountId, now)) ?? 0
}

export interface AiQuota {
  limit: number | null
  used: number
  exceeded: boolean
}

/**
 * Monthly quota for an account on the platform key. Reads with the
 * service role, so it works from any route regardless of the caller's
 * RLS (usage rows are admin-only).
 */
export async function loadAiQuota(accountId: string): Promise<AiQuota> {
  const admin = supabaseAdmin()
  // The plan's AI replies + extras (migration 074); with no plan, the
  // account's own ai_monthly_limit, as before.
  const { limits } = await loadPlanSnapshot(accountId)
  const limit = limits.ai_replies
  if (limit === null) return { limit: null, used: 0, exceeded: false }
  const used = await tryCountAiRunsThisMonth(admin, accountId)
  if (used === null) {
    // Fail closed: an account with a finite cap could otherwise run
    // unmetered while the usage table is unreadable. Only this call is
    // refused; the next message checks again.
    console.error(
      `[ai platform] CRITICAL: AI usage for account ${accountId} is unreadable; treating its monthly limit (${limit}) as reached for this run.`,
    )
    return { limit, used: limit, exceeded: true }
  }
  return { limit, used, exceeded: used >= limit }
}
