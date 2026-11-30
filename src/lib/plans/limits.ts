// Pure plan math (no I/O), shared by the server and the browser.

import { MODULE_KEYS, isModuleEnabled, type EnabledModules } from '@/lib/modules'
import { businessDate, businessLocalToInstant, businessToday } from '@/lib/business-timezone'
import { businessTypeModules, type BusinessType } from '@/lib/accounts/business-types'

import {
  EXPIRING_DAYS,
  GRACE_DAYS,
  MONTHLY_RESOURCES,
  PLAN_LIMIT_COLUMN,
  PLAN_RESOURCES,
  type AccountExtra,
  type PlanAddon,
  type Limits,
  type PlanLimitsRow,
  type PlanResource,
  type PlanState,
  type PlanStatus,
} from './types'

const DAY_MS = 24 * 60 * 60 * 1000

/** Extras that count right now (no expiry, or expiring in the future). */
export function activeExtras(extras: AccountExtra[], now: Date = new Date()): AccountExtra[] {
  return extras.filter((e) => !e.expires_at || Date.parse(e.expires_at) > now.getTime())
}

/**
 * The account's limits: plan value + active extras, NULL = unlimited.
 * With no plan nothing is capped, except the AI's own per-account limit
 * (`accounts.ai_monthly_limit`, migration 072), which also replaces the
 * plan's AI value when it is set. Mirrors `account_plan_limit` in SQL.
 */
export function effectiveLimits(
  plan: PlanLimitsRow | null,
  extras: AccountExtra[],
  aiMonthlyLimit: number | null = null,
  now: Date = new Date(),
): Limits {
  const live = activeExtras(extras, now)
  const limits = {} as Limits
  for (const resource of PLAN_RESOURCES) {
    let base: number | null = plan ? plan[PLAN_LIMIT_COLUMN[resource]] : null
    if (resource === 'ai_replies' && aiMonthlyLimit !== null) base = aiMonthlyLimit
    if (base === null) {
      limits[resource] = null
      continue
    }
    const added = live
      .filter((e) => e.resource === resource)
      .reduce((sum, e) => sum + e.quantity, 0)
    limits[resource] = base + added
  }
  return limits
}

/**
 * The module switches an account gets from its plan, its business type
 * (migration 088: the other verticals off; its own vertical on only when
 * the plan includes a sector module, migration 090) and its module extras,
 * in that order: every module key, explicitly on or off, ready to be
 * written to `accounts.enabled_modules`. A key the plan doesn't mention
 * keeps the module's default (on, except the default-off ones). An extra
 * from a catalog add-on switches on every module of that add-on.
 */
export function planModules(
  planModulesMap: EnabledModules,
  extras: AccountExtra[],
  now: Date = new Date(),
  businessType: BusinessType | null = null,
  opts: { sectorIncluded?: number; addons?: Pick<PlanAddon, 'id' | 'modules'>[] } = {},
): EnabledModules {
  const out: EnabledModules = {}
  for (const key of MODULE_KEYS) out[key] = isModuleEnabled(planModulesMap, key)
  Object.assign(
    out,
    // undefined = the plan was read before migration 090: keep the old rule.
    businessTypeModules(businessType, {
      includeOwn: opts.sectorIncluded === undefined || opts.sectorIncluded > 0,
    }),
  )
  const addonModules = new Map((opts.addons ?? []).map((a) => [a.id, a.modules]))
  for (const e of activeExtras(extras, now)) {
    if (e.resource !== 'module') continue
    const keys = (e.addon_id && addonModules.get(e.addon_id)) || (e.module_key ? [e.module_key] : [])
    for (const key of keys) out[key] = true
  }
  return out
}

export interface PlanStateInfo {
  state: PlanState
  /** Whole days until the paid-up date (negative once it passed). */
  daysLeft: number | null
  /** When an expired account gets suspended. */
  suspendsAt: string | null
}

export function planState(
  args: { hasPlan: boolean; status: PlanStatus; expiresAt: string | null },
  now: Date = new Date(),
): PlanStateInfo {
  if (args.status === 'suspended') return { state: 'suspended', daysLeft: null, suspendsAt: null }
  if (!args.hasPlan) return { state: 'none', daysLeft: null, suspendsAt: null }
  if (!args.expiresAt) {
    return { state: args.status === 'trial' ? 'trial' : 'active', daysLeft: null, suspendsAt: null }
  }
  const expires = Date.parse(args.expiresAt)
  const daysLeft = Math.ceil((expires - now.getTime()) / DAY_MS)
  const suspendsAt = new Date(expires + GRACE_DAYS * DAY_MS).toISOString()
  if (now.getTime() >= expires + GRACE_DAYS * DAY_MS) {
    return { state: 'suspended', daysLeft, suspendsAt }
  }
  if (now.getTime() >= expires) return { state: 'past_due', daysLeft, suspendsAt }
  if (args.status === 'trial') return { state: 'trial', daysLeft, suspendsAt }
  if (daysLeft <= EXPIRING_DAYS) return { state: 'expiring', daysLeft, suspendsAt }
  return { state: 'active', daysLeft, suspendsAt }
}

/** True when the account may not use the paid features. */
export function isBlockedState(state: PlanState): boolean {
  return state === 'suspended'
}

/** How full a limit is: ok, warn (≥80%) or full (≥100%). */
export function usageLevel(used: number, limit: number | null): 'ok' | 'warn' | 'full' {
  if (limit === null) return 'ok'
  if (used >= limit) return 'full'
  if (used >= limit * 0.8) return 'warn'
  return 'ok'
}

/** How many more of `resource` fit (Infinity when unlimited). */
export function remaining(used: number, limit: number | null): number {
  return limit === null ? Infinity : Math.max(0, limit - used)
}

/**
 * Key that makes a usage alert go out once: per business month for
 * monthly resources, per limit value for the rest (so raising the limit
 * re-arms the alert).
 */
export function usageAlertKey(
  resource: PlanResource,
  threshold: 80 | 100,
  limit: number,
  monthKey: string,
): string {
  return MONTHLY_RESOURCES.has(resource)
    ? `${resource}:${monthKey}:${threshold}`
    : `${resource}:${limit}:${threshold}`
}

/** New paid-up date when the owner pays one more period. */
export function extendPaidUntil(
  current: string | null,
  interval: 'month' | 'year',
  now: Date = new Date(),
): string {
  const start = current && Date.parse(current) > now.getTime() ? new Date(current) : now
  const next = new Date(start)
  if (interval === 'year') next.setUTCFullYear(next.getUTCFullYear() + 1)
  else next.setUTCMonth(next.getUTCMonth() + 1)
  return next.toISOString()
}

export interface MonthlyForecast {
  /** How many are left this month (Infinity when unlimited). */
  remaining: number
  /** Business-local date (YYYY-MM-DD) the monthly count starts over. */
  resetsOn: string
  /** Business-local date the limit runs out at this month's pace, or
   *  null when it lasts the month (or there's no limit / no usage yet).
   *  Today when it's already used up. */
  runsOutOn: string | null
}

/**
 * Remaining, reset date and run-out projection for a monthly resource
 * (AI replies, broadcasts), counted per business month like the server
 * does. The pace is this month's usage over the time elapsed so far.
 */
export function monthlyForecast(used: number, limit: number | null, now: Date = new Date()): MonthlyForecast {
  const today = businessToday(now)
  const [y, m] = today.split('-').map(Number)
  const nextMonth = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`
  const left = remaining(used, limit)
  const base = { remaining: left, resetsOn: nextMonth }
  if (limit === null || used <= 0) return { ...base, runsOutOn: null }
  if (left === 0) return { ...base, runsOutOn: today }

  const monthStart = businessLocalToInstant(`${today.slice(0, 7)}-01`, '00:00').getTime()
  const resetAt = businessLocalToInstant(nextMonth, '00:00').getTime()
  // At least an hour elapsed, so a burst in the first minutes of the
  // month doesn't project an absurd pace.
  const elapsed = Math.max(now.getTime() - monthStart, 60 * 60 * 1000)
  const perMs = used / elapsed
  const runOutAt = now.getTime() + left / perMs
  return { ...base, runsOutOn: runOutAt < resetAt ? businessDate(new Date(runOutAt)) : null }
}
