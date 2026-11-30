// ============================================================
// Abuse limits for the public web-widget endpoint.
//
// The widget key is public and the visitor id is chosen by the browser,
// so a script can send each message as a "new visitor": every one would
// create a contact + conversation and spend an AI run from the account's
// monthly cap (which pauses the AI on WhatsApp too). These checks bound
// that by client IP, by new visitors per widget, and by AI replies per
// visitor per day. Every limit can be tuned or switched off by env var
// (see RATE_LIMITS in lib/rate-limit.ts and .env.example).
//
// Like every limiter here they live in one process's memory, which is
// fine for the single Dokploy container.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { checkRateLimit, envRateLimit, RATE_LIMITS, type RateLimitResult } from '@/lib/rate-limit'
import { businessLocalToInstant, businessToday } from '@/lib/business-timezone'

type Env = Record<string, string | undefined>

/** AI replies one widget visitor can get per business day. */
export const WIDGET_AI_REPLIES_PER_CONTACT_DAY = 60

function firstFailure(
  checks: { key: string; envVar: string; base: { limit: number; windowMs: number } }[],
  env: Env,
): RateLimitResult | null {
  for (const c of checks) {
    const opts = envRateLimit(c.base, c.envVar, env)
    if (!opts) continue
    const result = checkRateLimit(c.key, opts)
    if (!result.success) return result
  }
  return null
}

/** Per client IP + widget: messages per minute and per day. Null = allowed. */
export function checkWidgetIpLimits(
  widgetKey: string,
  ip: string,
  env: Env = process.env,
): RateLimitResult | null {
  return firstFailure(
    [
      {
        key: `widget-ip:${widgetKey}:${ip}`,
        envVar: 'WIDGET_IP_MESSAGES_PER_MINUTE',
        base: RATE_LIMITS.widgetIpMessage,
      },
      {
        key: `widget-ip-day:${widgetKey}:${ip}`,
        envVar: 'WIDGET_IP_MESSAGES_PER_DAY',
        base: RATE_LIMITS.widgetIpMessageDaily,
      },
    ],
    env,
  )
}

/**
 * A NEW visitor (one that will create a contact): per client IP +
 * widget, then per widget overall. Null = allowed.
 */
export function checkWidgetNewVisitorLimits(
  widgetKey: string,
  ip: string,
  env: Env = process.env,
): RateLimitResult | null {
  return firstFailure(
    [
      {
        key: `widget-new-ip:${widgetKey}:${ip}`,
        envVar: 'WIDGET_NEW_VISITORS_PER_IP_HOUR',
        base: RATE_LIMITS.widgetNewVisitorIp,
      },
      {
        key: `widget-new:${widgetKey}`,
        envVar: 'WIDGET_NEW_VISITORS_PER_HOUR',
        base: RATE_LIMITS.widgetNewVisitor,
      },
    ],
    env,
  )
}

/**
 * Daily AI-reply budget per widget visitor: WIDGET_AI_REPLIES_PER_CONTACT_DAY
 * by default, the env value when it is a positive integer, null (no
 * budget) when it is 0/off.
 */
export function widgetAiDailyBudget(env: Env = process.env): number | null {
  const raw = env.WIDGET_AI_REPLIES_PER_CONTACT_DAY?.trim().toLowerCase()
  if (!raw) return WIDGET_AI_REPLIES_PER_CONTACT_DAY
  if (raw === '0' || raw === 'off' || raw === 'false') return null
  const n = Number(raw)
  return Number.isInteger(n) && n > 0 ? n : WIDGET_AI_REPLIES_PER_CONTACT_DAY
}

/** First instant of the current business day (Santo Domingo). */
export function businessDayStart(now: Date = new Date()): Date {
  return businessLocalToInstant(businessToday(now), '00:00')
}

/**
 * AI replies sent in this conversation since the business day began, or
 * null when the count can't be read (the caller then lets the AI answer:
 * the per-conversation cap and the monthly cap still apply).
 */
export async function countAiRepliesToday(
  db: SupabaseClient,
  conversationId: string,
  now: Date = new Date(),
): Promise<number | null> {
  const { count, error } = await db
    .from('messages')
    .select('id', { count: 'exact', head: true })
    .eq('conversation_id', conversationId)
    .eq('ai_generated', true)
    .gte('created_at', businessDayStart(now).toISOString())
  if (error) {
    console.error('[widget limits] AI reply count failed:', error.message)
    return null
  }
  return count ?? 0
}
