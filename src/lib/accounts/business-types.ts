// ============================================================
// Business types (migration 088) — shared by the server and the browser.
//
// The type an account picks (at signup, when the super admin creates it,
// or in the onboarding wizard) shapes its start (prompt, wizard steps)
// and its business-specific ("vertical") modules on top of its plan:
//   - the other verticals are switched off, so a restaurant never sees
//     doctors and a clinic never sees tables,
//   - its own vertical is switched on only when the plan includes a
//     sector module (`plans.sector_modules_included`, migration 090:
//     Negocio). Otherwise it is a paid add-on (account extras), and the
//     plan's own switch stands,
//   - 'general' leaves the verticals as the plan says.
// Accounts with no plan have no limits, so they get their own vertical.
// Everything else (Instagram, broadcasts, reports…) stays the plan's.
// Module extras still win over all of this (planModules in limits.ts).
// ============================================================

import type { EnabledModules, ModuleKey } from '@/lib/modules'

export const BUSINESS_TYPES = [
  'general',
  'appointments',
  'clinic',
  'restaurant',
  'events',
  'real_estate',
  'store',
] as const

export type BusinessType = (typeof BUSINESS_TYPES)[number]

export function isBusinessType(value: unknown): value is BusinessType {
  return typeof value === 'string' && (BUSINESS_TYPES as readonly string[]).includes(value)
}

/** Modules that only make sense for one kind of business. */
export const VERTICAL_MODULES: readonly ModuleKey[] = [
  'clinic',
  'restaurant',
  'waitlist',
  'events',
  'properties',
]

/** The vertical modules each business type turns on. */
export const BUSINESS_TYPE_MODULES: Record<BusinessType, readonly ModuleKey[]> = {
  general: [],
  appointments: [],
  clinic: ['clinic'],
  restaurant: ['restaurant', 'waitlist'],
  events: ['events'],
  real_estate: ['properties'],
  store: [],
}

/**
 * The module switches a business type forces, or {} for none/general:
 * the other verticals off and, with `includeOwn` (the default: accounts
 * with no plan), its own vertical on. Without it the own vertical keeps
 * whatever the plan says. Pure.
 */
export function businessTypeModules(
  type: BusinessType | null | undefined,
  opts: { includeOwn?: boolean } = {},
): EnabledModules {
  if (!type || type === 'general') return {}
  const includeOwn = opts.includeOwn !== false
  const own = new Set(BUSINESS_TYPE_MODULES[type])
  const out: EnabledModules = {}
  for (const key of VERTICAL_MODULES) {
    if (!own.has(key)) out[key] = false
    else if (includeOwn) out[key] = true
  }
  return out
}

/** Whether the onboarding wizard should ask for the appointment hours. */
export function usesAppointmentAgenda(type: BusinessType | null | undefined): boolean {
  return type !== 'restaurant' && type !== 'events' && type !== 'store'
}
