// Validation for the super admin's plan and extra forms (pure).

import { businessLocalToInstant, businessToday } from '@/lib/business-timezone'
import { isModuleKey, MODULE_KEYS, type EnabledModules, type ModuleKey } from '@/lib/modules'

import {
  PLAN_LIMIT_COLUMN,
  PLAN_RESOURCES,
  isPlanResource,
  type BillingInterval,
  type ExtraResource,
  type PlanLimitsRow,
  type PlanWebsite,
} from './types'
import { featureLines } from './public'

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string }

/** A limit field: blank/null = unlimited, otherwise a whole number ≥ 0. */
export function parseLimit(raw: unknown): { ok: true; value: number | null } | { ok: false } {
  if (raw === null || raw === undefined || raw === '') return { ok: true, value: null }
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim())
  if (!Number.isInteger(n) || n < 0 || n > 100_000_000) return { ok: false }
  return { ok: true, value: n }
}

export interface PlanInput extends PlanLimitsRow {
  name: string
  description: string | null
  price: number
  currency: string
  billing_interval: BillingInterval
  modules: EnabledModules
  is_active: boolean
  sort_order: number
  /** Sector modules included for free (migration 090). */
  sector_modules_included: number
}

export function parsePlanInput(body: unknown): Parsed<PlanInput> {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const name = typeof b.name === 'string' ? b.name.trim() : ''
  if (!name || name.length > 80) return { ok: false, error: 'name is required (max 80 characters)' }
  const description =
    typeof b.description === 'string' && b.description.trim()
      ? b.description.trim().slice(0, 500)
      : null
  const price = Number(b.price ?? 0)
  if (!Number.isFinite(price) || price < 0) return { ok: false, error: 'price must be ≥ 0' }
  const currency =
    typeof b.currency === 'string' && /^[A-Za-z]{3}$/.test(b.currency.trim())
      ? b.currency.trim().toUpperCase()
      : 'USD'
  const billing_interval: BillingInterval = b.billing_interval === 'year' ? 'year' : 'month'

  const limits = {} as PlanLimitsRow
  for (const resource of PLAN_RESOURCES) {
    const column = PLAN_LIMIT_COLUMN[resource]
    const parsed = parseLimit(b[column])
    if (!parsed.ok) return { ok: false, error: `${column} must be a whole number ≥ 0 or blank` }
    limits[column] = parsed.value
  }

  const modules: EnabledModules = {}
  const rawModules = (b.modules && typeof b.modules === 'object' ? b.modules : {}) as Record<
    string,
    unknown
  >
  for (const key of MODULE_KEYS) {
    if (typeof rawModules[key] === 'boolean') modules[key] = rawModules[key] as boolean
  }

  const sortRaw = Number(b.sort_order ?? 0)
  const sector = parseLimit(b.sector_modules_included ?? 0)
  if (!sector.ok || (sector.value ?? 0) > 10) {
    return { ok: false, error: 'sector_modules_included must be a whole number from 0 to 10' }
  }
  return {
    ok: true,
    value: {
      name,
      description,
      price: Math.round(price * 100) / 100,
      currency,
      billing_interval,
      ...limits,
      modules,
      is_active: b.is_active !== false,
      sort_order: Number.isInteger(sortRaw) ? sortRaw : 0,
      sector_modules_included: sector.value ?? 0,
    },
  }
}

/** The plan columns added by migration 090, dropped when it hasn't run. */
export function withoutPlanAddonColumns<T extends object>(row: T): Omit<T, 'sector_modules_included'> {
  const copy = { ...row } as T & { sector_modules_included?: unknown }
  delete copy.sector_modules_included
  return copy
}

/**
 * The website fields of the plan form (migration 089). Never fails: bad
 * values fall back to the defaults. The feature list is stored cleaned,
 * one line per bullet.
 */
export function parsePlanWebsiteInput(body: unknown): PlanWebsite {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const lines = featureLines(typeof b.features === 'string' ? b.features : '')
  const heading =
    typeof b.features_heading === 'string' ? b.features_heading.trim().slice(0, 80) : ''
  return {
    features: lines.length ? lines.join('\n') : null,
    features_heading: heading || null,
    featured: b.featured === true,
    contact_sales: b.contact_sales === true,
    show_on_website: b.show_on_website !== false,
  }
}

export type ExtraDuration = 'permanent' | 'month' | 'until'

export interface ExtraInput {
  resource: ExtraResource
  quantity: number
  module_key: ModuleKey | null
  expires_at: string | null
  note: string | null
  /**
   * A catalog add-on (migration 090). The route checks it exists and fills
   * module_key with its first module and the price with the catalog's
   * when none was typed.
   */
  addon_id: string | null
  /** Monthly price for this client; null = not billed (a gift). */
  price: number | null
  currency: string | null
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A price field: blank = null, otherwise a number ≥ 0 rounded to cents. */
export function parsePrice(raw: unknown): { ok: true; value: number | null } | { ok: false } {
  if (raw === null || raw === undefined || raw === '') return { ok: true, value: null }
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim())
  if (!Number.isFinite(n) || n < 0 || n > 10_000_000) return { ok: false }
  return { ok: true, value: Math.round(n * 100) / 100 }
}

/** First instant of the next business month (when "this month" extras end). */
export function nextBusinessMonthStart(now: Date = new Date()): Date {
  const [y, m] = businessToday(now).split('-').map(Number)
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`
  return businessLocalToInstant(next, '00:00')
}

/** End of a business-local date (the extra counts that whole day). */
export function endOfBusinessDay(dateISO: string): Date {
  return new Date(businessLocalToInstant(dateISO, '00:00').getTime() + 24 * 60 * 60 * 1000)
}

export function parseExtraInput(body: unknown, now: Date = new Date()): Parsed<ExtraInput> {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const resource = b.resource
  let module_key: ModuleKey | null = null
  let addon_id: string | null = null
  let quantity = 0
  if (resource === 'addon') {
    if (typeof b.addon_id !== 'string' || !UUID_RE.test(b.addon_id)) {
      return { ok: false, error: 'addon_id is not an add-on' }
    }
    addon_id = b.addon_id
  } else if (resource === 'module') {
    if (typeof b.module_key !== 'string' || !isModuleKey(b.module_key)) {
      return { ok: false, error: 'module_key is not a module' }
    }
    module_key = b.module_key
  } else if (isPlanResource(resource)) {
    const n = Number(b.quantity)
    if (!Number.isInteger(n) || n <= 0 || n > 100_000_000) {
      return { ok: false, error: 'quantity must be a whole number > 0' }
    }
    quantity = n
  } else {
    return { ok: false, error: 'unknown resource' }
  }

  const duration = b.duration as ExtraDuration
  let expires_at: string | null = null
  if (duration === 'month') {
    expires_at = nextBusinessMonthStart(now).toISOString()
  } else if (duration === 'until') {
    const until = typeof b.until === 'string' ? b.until : ''
    if (!/^\d{4}-\d{2}-\d{2}$/.test(until) || until < businessToday(now)) {
      return { ok: false, error: 'until must be a date from today on' }
    }
    expires_at = endOfBusinessDay(until).toISOString()
  } else if (duration !== 'permanent') {
    return { ok: false, error: 'duration must be permanent, month or until' }
  }

  const price = parsePrice(b.price)
  if (!price.ok) return { ok: false, error: 'price must be a number ≥ 0 or blank' }
  const currency =
    price.value !== null && typeof b.currency === 'string' && /^[A-Za-z]{3}$/.test(b.currency.trim())
      ? b.currency.trim().toUpperCase()
      : null

  const note =
    typeof b.note === 'string' && b.note.trim() ? b.note.trim().slice(0, 200) : null
  return {
    ok: true,
    value: {
      resource: addon_id ? 'module' : (resource as ExtraResource),
      quantity,
      module_key,
      expires_at,
      note,
      addon_id,
      price: price.value,
      currency,
    },
  }
}
