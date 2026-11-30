// ============================================================
// Business types (migration 088) — shared by the server and the browser.
//
// The type an account picks (at signup, when the super admin creates it,
// or in the onboarding wizard) decides which business-specific
// ("vertical") modules it gets on top of its plan:
//   - its own vertical modules are switched on,
//   - the other verticals are switched off, so a restaurant never sees
//     doctors and a clinic never sees tables,
//   - 'general' leaves the verticals as the plan says.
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
 * The module switches a business type forces, or {} for none/general.
 * Pure.
 */
export function businessTypeModules(type: BusinessType | null | undefined): EnabledModules {
  if (!type || type === 'general') return {}
  const own = new Set(BUSINESS_TYPE_MODULES[type])
  const out: EnabledModules = {}
  for (const key of VERTICAL_MODULES) out[key] = own.has(key)
  return out
}

/** Whether the onboarding wizard should ask for the appointment hours. */
export function usesAppointmentAgenda(type: BusinessType | null | undefined): boolean {
  return type !== 'restaurant' && type !== 'events' && type !== 'store'
}
