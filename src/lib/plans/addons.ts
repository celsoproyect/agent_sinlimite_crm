// ============================================================
// Add-on modules (migration 090) — pure helpers shared by the server,
// the browser and the public website API.
//
// An add-on is a set of modules sold on top of any plan at a monthly
// price ("Restaurante +$29/mes"). The super admin edits the catalog in
// Super admin → Planes → Módulos adicionales and gives one to an account
// as an extra (Cuentas y consumo → Plan), with the price agreed for that
// client. Sector add-ons (clinic, restaurant…) are the ones a plan may
// include for free (`plans.sector_modules_included`).
// ============================================================

import { isModuleKey, type ModuleKey } from '@/lib/modules'

import type { PlanAddon } from './types'

export const ADDON_COLUMNS =
  'id, name, description, modules, price, currency, is_sector, is_active, show_on_website, sort_order'

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string }

function moduleList(raw: unknown): ModuleKey[] {
  const list = Array.isArray(raw) ? raw : []
  const out: ModuleKey[] = []
  for (const key of list) {
    if (typeof key === 'string' && isModuleKey(key) && !out.includes(key)) out.push(key)
  }
  return out
}

export function normalizeAddon(row: Record<string, unknown>): PlanAddon {
  return {
    id: String(row.id ?? ''),
    name: String(row.name ?? ''),
    description: typeof row.description === 'string' && row.description ? row.description : null,
    modules: moduleList(row.modules),
    price: Number(row.price ?? 0),
    currency: typeof row.currency === 'string' && row.currency ? row.currency : 'USD',
    is_sector: row.is_sector === true,
    is_active: row.is_active !== false,
    show_on_website: row.show_on_website !== false,
    sort_order: Number.isInteger(row.sort_order) ? (row.sort_order as number) : 0,
  }
}

export function sortAddons<T extends Pick<PlanAddon, 'sort_order' | 'price' | 'name'>>(list: T[]): T[] {
  return [...list].sort(
    (a, b) => a.sort_order - b.sort_order || a.price - b.price || a.name.localeCompare(b.name),
  )
}

export type AddonInput = Omit<PlanAddon, 'id'>

/** The super admin's add-on form. */
export function parseAddonInput(body: unknown): Parsed<AddonInput> {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const name = typeof b.name === 'string' ? b.name.trim() : ''
  if (!name || name.length > 80) return { ok: false, error: 'name is required (max 80 characters)' }
  const description =
    typeof b.description === 'string' && b.description.trim()
      ? b.description.trim().slice(0, 500)
      : null
  const modules = moduleList(b.modules)
  if (modules.length === 0) return { ok: false, error: 'pick at least one module' }
  const price = Number(b.price ?? 0)
  if (!Number.isFinite(price) || price < 0) return { ok: false, error: 'price must be ≥ 0' }
  const currency =
    typeof b.currency === 'string' && /^[A-Za-z]{3}$/.test(b.currency.trim())
      ? b.currency.trim().toUpperCase()
      : 'USD'
  const sortRaw = Number(b.sort_order ?? 0)
  return {
    ok: true,
    value: {
      name,
      description,
      modules,
      price: Math.round(price * 100) / 100,
      currency,
      is_sector: b.is_sector === true,
      is_active: b.is_active !== false,
      show_on_website: b.show_on_website !== false,
      sort_order: Number.isInteger(sortRaw) ? sortRaw : 0,
    },
  }
}

/** The WhatsApp message a client sends to ask for an add-on. */
export function addonRequestText(accountName: string, addonName: string): string {
  return `Hola, quiero agregar el módulo ${addonName} a la cuenta ${accountName}.`
}
