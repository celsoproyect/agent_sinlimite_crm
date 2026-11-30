// ============================================================
// Plans (migration 074) — shared by the server and the browser.
//
// A plan sets the limits an account gets (NULL = unlimited) and the
// modules it includes. `account_extras` add resources to one account on
// top of its plan. An account with no plan has no limits at all.
// ============================================================

import type { EnabledModules, ModuleKey } from '@/lib/modules'

/** Limited resources. Monthly ones reset on the 1st (business month). */
export const PLAN_RESOURCES = [
  'ai_replies',
  'users',
  'contacts',
  'broadcasts',
  'kb_documents',
] as const

export type PlanResource = (typeof PLAN_RESOURCES)[number]

export function isPlanResource(value: unknown): value is PlanResource {
  return typeof value === 'string' && (PLAN_RESOURCES as readonly string[]).includes(value)
}

export const MONTHLY_RESOURCES: ReadonlySet<PlanResource> = new Set<PlanResource>([
  'ai_replies',
  'broadcasts',
])

/** The plans column that holds each resource's limit. */
export const PLAN_LIMIT_COLUMN: Record<PlanResource, keyof PlanLimitsRow> = {
  ai_replies: 'ai_replies_month',
  users: 'max_users',
  contacts: 'max_contacts',
  broadcasts: 'broadcasts_month',
  kb_documents: 'max_kb_documents',
}

export interface PlanLimitsRow {
  ai_replies_month: number | null
  max_users: number | null
  max_contacts: number | null
  broadcasts_month: number | null
  max_kb_documents: number | null
}

export type BillingInterval = 'month' | 'year'

export interface Plan extends PlanLimitsRow {
  id: string
  name: string
  description: string | null
  price: number
  currency: string
  billing_interval: BillingInterval
  modules: EnabledModules
  is_active: boolean
  sort_order: number
  /**
   * Sector modules the plan includes for free (migration 090; 0 before).
   * The account's business type picks which one; any other sector module
   * is a paid add-on.
   */
  sector_modules_included?: number
}

/**
 * An add-on sold on top of any plan (migration 090, Super admin → Planes →
 * Módulos adicionales): the modules it switches on and its monthly price.
 */
export interface PlanAddon {
  id: string
  name: string
  description: string | null
  modules: ModuleKey[]
  price: number
  currency: string
  /** A business-specific module (clinic, restaurant…): a plan may include one. */
  is_sector: boolean
  is_active: boolean
  show_on_website: boolean
  sort_order: number
}

/**
 * How a plan shows on the public website (migration 089). The website
 * reads it from GET /api/public/plans (src/lib/plans/public.ts).
 */
export interface PlanWebsite {
  /** The card's bullet list, one per line (the limit lines are added by the website). */
  features: string | null
  /** Label above the list; blank = "Incluye". */
  features_heading: string | null
  /** "El más elegido" tag. */
  featured: boolean
  /** "Hablar con ventas" instead of "Contratar plan". */
  contact_sales: boolean
  show_on_website: boolean
}

export const PLAN_WEBSITE_DEFAULTS: PlanWebsite = {
  features: null,
  features_heading: null,
  featured: false,
  contact_sales: false,
  show_on_website: true,
}

export type ExtraResource = PlanResource | 'module'

export interface AccountExtra {
  id: string
  resource: ExtraResource
  quantity: number
  module_key: ModuleKey | null
  expires_at: string | null
  note: string | null
  created_at: string
  /** The catalog add-on it came from (migration 090). */
  addon_id?: string | null
  /** What the client pays for it each month while it is active; null = not billed. */
  price?: number | null
  currency?: string | null
}

/** Stored status. Expiry turns into past_due/suspended in planState(). */
export type PlanStatus = 'trial' | 'active' | 'suspended'

export const PLAN_STATUSES: readonly PlanStatus[] = ['trial', 'active', 'suspended']

/**
 * What the account is living through right now:
 * - none: no plan, no limits (accounts from before plans existed)
 * - trial / active: running normally
 * - expiring: paid up, but the date is less than EXPIRING_DAYS away
 * - past_due: the date passed; still working during the grace days
 * - suspended: by hand, or GRACE_DAYS after the date
 */
export type PlanState = 'none' | 'trial' | 'active' | 'expiring' | 'past_due' | 'suspended'

/** Days an expired account keeps working before it is suspended. */
export const GRACE_DAYS = 7
/** Days before expiry when the owner starts getting reminded. */
export const EXPIRING_DAYS = 5
/** Days a new trial lasts when the super admin picks "Prueba". */
export const TRIAL_DAYS = 14

/**
 * Plans are quoted per client (implementation + monthly fee), not sold
 * from a price list (owner, 2026-11-30). While false, no price leaves the
 * server except to super admins: GET /api/public/plans, the public signup
 * and the client's Mi plan answer without prices. The website has its own
 * switch (SHOW_PRICES in website/index.html): flip both together.
 */
export const PUBLISH_PRICES = false

/** The business WhatsApp line (same as the website's trial buttons). */
export const SALES_WHATSAPP = '18298059191'

export function upgradeUrl(accountName: string, planName: string | null): string {
  const text = planName
    ? `Hola, quiero mejorar el plan ${planName} de la cuenta ${accountName}.`
    : `Hola, quiero un plan para la cuenta ${accountName}.`
  return `https://wa.me/${SALES_WHATSAPP}?text=${encodeURIComponent(text)}`
}

export type Limits = Record<PlanResource, number | null>
export type Usage = Record<PlanResource, number>
