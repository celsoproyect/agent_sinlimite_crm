// ============================================================
// Plans as the public website sees them (migration 089). Pure: the route
// GET /api/public/plans loads the rows and these helpers decide which
// plans show and what the website gets. Only marketing fields go out:
// no account counts, no ids of anything but the plan itself.
//
// The website (website/index.html, section "Planes") draws the cards
// and the compare table from this, and keeps its hand-written cards
// when the answer is empty or fails. While PUBLISH_PRICES is false the
// route drops every price (withoutPrices).
// ============================================================

import { isModuleEnabled, MODULE_KEYS, type ModuleKey } from '@/lib/modules'

import {
  PLAN_WEBSITE_DEFAULTS,
  type BillingInterval,
  type Plan,
  type PlanAddon,
  type PlanLimitsRow,
  type PlanWebsite,
} from './types'

/** The migration-089 columns, selected next to PLAN_COLUMNS. */
export const PLAN_WEBSITE_COLUMNS = 'features, features_heading, featured, contact_sales, show_on_website'

/** A column that isn't there yet (089 not applied), as opposed to the whole table. */
export function isMissingColumn(code: string | undefined): boolean {
  return code === '42703' || code === 'PGRST204'
}

export function normalizePlanWebsite(row: Record<string, unknown>): PlanWebsite {
  return {
    features: typeof row.features === 'string' ? row.features : null,
    features_heading: typeof row.features_heading === 'string' ? row.features_heading : null,
    featured: row.featured === true,
    contact_sales: row.contact_sales === true,
    show_on_website: row.show_on_website !== false,
  }
}

export const DEFAULT_FEATURES_HEADING = 'Incluye'
export const MAX_FEATURE_LINES = 40
export const MAX_FEATURE_LENGTH = 200

/** The bullet list typed in Super admin → Planes, one per line. */
export function featureLines(text: string | null | undefined): string[] {
  if (!text) return []
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*[-•*]\s*/, '').trim())
    .filter(Boolean)
    .map((line) => line.slice(0, MAX_FEATURE_LENGTH))
    .slice(0, MAX_FEATURE_LINES)
}

/**
 * The list a plan gets when nobody wrote one: a line per module it
 * includes, in this order. Only modules a customer would recognize.
 */
const MODULE_FEATURES: Partial<Record<ModuleKey, string>> = {
  agents: 'Agente de IA que atiende y vende',
  ai_qualification: 'Precalificación de clientes por IA',
  catalog: 'Catálogo con fotos y precios',
  inbox: 'Bandeja compartida y contactos',
  broadcasts: 'Difusiones por WhatsApp',
  agenda: 'Agenda con citas por IA y recordatorios',
  widget_booking: 'Citas desde el chat de tu web',
  pipelines: 'Embudos de venta y cierres',
  leads: 'Leads de formularios',
  automations: 'Automatizaciones',
  flows: 'Flujos de seguimiento',
  google_calendar: 'Google Calendar',
  reports: 'Reportes',
  telegram: 'Asistente del dueño en Telegram',
  instagram: 'Instagram',
  messenger: 'Facebook Messenger',
  clinic: 'Módulo de profesionales',
  restaurant: 'Módulo de restaurante',
  events: 'Módulo de eventos',
  properties: 'Módulo inmobiliario',
}

export interface PublicPlan {
  id: string
  name: string
  description: string | null
  /** Absent while prices are hidden (PUBLISH_PRICES). */
  price?: number
  currency?: string
  billing_interval: BillingInterval
  limits: PlanLimitsRow
  featured: boolean
  contact_sales: boolean
  features_heading: string
  features: string[]
  /** The modules it includes (the website's compare table reads them). */
  modules: ModuleKey[]
  /** Sector modules included for free (migration 090; 0 before). */
  sector_modules_included: number
}

/** An add-on as the website shows it (migration 090). */
export interface PublicAddon {
  id: string
  name: string
  description: string | null
  /** Absent while prices are hidden (PUBLISH_PRICES). */
  price?: number
  currency?: string
  is_sector: boolean
  modules: ModuleKey[]
}

/** Active add-ons marked for the website, in the Super admin order. */
export function websiteAddons(rows: PlanAddon[]): PublicAddon[] {
  return rows
    .filter((a) => a.is_active && a.show_on_website && a.modules.length > 0)
    .sort((a, b) => a.sort_order - b.sort_order || a.price - b.price || a.name.localeCompare(b.name))
    .map((a) => ({
      id: a.id,
      name: a.name,
      description: a.description?.trim() || null,
      price: Number(a.price ?? 0),
      currency: a.currency || 'USD',
      is_sector: a.is_sector,
      modules: a.modules,
    }))
}

export type WebsitePlanRow = Plan & PlanWebsite

export function toPublicPlan(plan: WebsitePlanRow): PublicPlan {
  const modules = MODULE_KEYS.filter((key) => isModuleEnabled(plan.modules ?? {}, key))
  const written = featureLines(plan.features)
  const features = written.length
    ? written
    : modules.flatMap((key) => (MODULE_FEATURES[key] ? [MODULE_FEATURES[key] as string] : []))
  return {
    id: plan.id,
    name: plan.name,
    description: plan.description?.trim() || null,
    price: Number(plan.price ?? 0),
    currency: plan.currency || 'USD',
    billing_interval: plan.billing_interval === 'year' ? 'year' : 'month',
    limits: {
      ai_replies_month: plan.ai_replies_month ?? null,
      max_users: plan.max_users ?? null,
      max_contacts: plan.max_contacts ?? null,
      broadcasts_month: plan.broadcasts_month ?? null,
      max_kb_documents: plan.max_kb_documents ?? null,
    },
    featured: !!plan.featured,
    contact_sales: !!plan.contact_sales,
    features_heading: plan.features_heading?.trim() || DEFAULT_FEATURES_HEADING,
    features,
    modules,
    sector_modules_included: Math.max(0, Number(plan.sector_modules_included ?? 0) || 0),
  }
}

/** The same plans and add-ons with no price or currency (quote mode). Pure. */
export function withoutPrices<T extends { plans: PublicPlan[]; addons: PublicAddon[] }>(body: T): T {
  const strip = <R extends { price?: number; currency?: string }>(row: R): R => {
    const copy = { ...row }
    delete copy.price
    delete copy.currency
    return copy
  }
  return { ...body, plans: body.plans.map(strip), addons: body.addons.map(strip) }
}

/** Active plans marked for the website, in the Super admin order. */
export function websitePlans(rows: Array<Plan & Partial<PlanWebsite>>): PublicPlan[] {
  return rows
    .map((row) => ({ ...PLAN_WEBSITE_DEFAULTS, ...row }) as WebsitePlanRow)
    .filter((plan) => plan.is_active && plan.show_on_website !== false)
    .sort((a, b) => a.sort_order - b.sort_order || a.price - b.price)
    .map(toPublicPlan)
}
