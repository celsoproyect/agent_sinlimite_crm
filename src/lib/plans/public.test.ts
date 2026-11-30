import { describe, it, expect } from 'vitest'

import { parsePlanWebsiteInput } from './parse'
import {
  featureLines,
  isMissingColumn,
  normalizePlanWebsite,
  toPublicPlan,
  websitePlans,
  withoutPrices,
  type WebsitePlanRow,
} from './public'

function plan(over: Partial<WebsitePlanRow> = {}): WebsitePlanRow {
  return {
    id: 'p1',
    name: 'Inicial',
    description: 'Para empezar.',
    price: 49,
    currency: 'USD',
    billing_interval: 'month',
    ai_replies_month: 1500,
    max_users: 2,
    max_contacts: null,
    broadcasts_month: 500,
    max_kb_documents: 10,
    modules: {},
    is_active: true,
    sort_order: 1,
    features: null,
    features_heading: null,
    featured: false,
    contact_sales: false,
    show_on_website: true,
    ...over,
  }
}

describe('featureLines', () => {
  it('splits one bullet per line, dropping blanks and bullet marks', () => {
    expect(featureLines('  - Agente de IA\r\n\n• Catálogo\n* Reportes  ')).toEqual([
      'Agente de IA',
      'Catálogo',
      'Reportes',
    ])
    expect(featureLines(null)).toEqual([])
  })
})

describe('toPublicPlan', () => {
  it('keeps only the website fields', () => {
    const p = toPublicPlan(plan({ features: 'Uno\nDos', features_heading: 'Todo lo de X, más', featured: true }))
    expect(p).toMatchObject({
      id: 'p1',
      name: 'Inicial',
      price: 49,
      featured: true,
      contact_sales: false,
      features_heading: 'Todo lo de X, más',
      features: ['Uno', 'Dos'],
      limits: { ai_replies_month: 1500, max_users: 2, max_contacts: null, max_kb_documents: 10 },
    })
    expect(Object.keys(p)).not.toContain('is_active')
    expect(Object.keys(p)).not.toContain('sort_order')
  })

  it('defaults the heading and builds the list from the modules when none was written', () => {
    const p = toPublicPlan(plan({ modules: { agenda: false, pipelines: true, leads: false } }))
    expect(p.features_heading).toBe('Incluye')
    expect(p.features).toContain('Agente de IA que atiende y vende')
    expect(p.features).toContain('Embudos de venta y cierres')
    expect(p.features).not.toContain('Agenda con citas por IA y recordatorios')
    expect(p.modules).toContain('pipelines')
    expect(p.modules).not.toContain('agenda')
    // Off-by-default modules stay out unless the plan switches them on.
    expect(p.modules).not.toContain('restaurant')
  })
})

describe('websitePlans', () => {
  it('lists active plans shown on the website, in order', () => {
    const rows = [
      plan({ id: 'c', name: 'Negocio', sort_order: 3 }),
      plan({ id: 'a', name: 'Inicial', sort_order: 1 }),
      plan({ id: 'h', name: 'Oculto', sort_order: 0, show_on_website: false }),
      plan({ id: 'x', name: 'Viejo', sort_order: 0, is_active: false }),
      plan({ id: 'b', name: 'Profesional', sort_order: 2 }),
    ]
    expect(websitePlans(rows).map((p) => p.id)).toEqual(['a', 'b', 'c'])
  })
})

describe('normalizePlanWebsite', () => {
  it('fills the defaults for a row without the 089 columns', () => {
    expect(normalizePlanWebsite({})).toEqual({
      features: null,
      features_heading: null,
      featured: false,
      contact_sales: false,
      show_on_website: true,
    })
  })

  it('only treats missing columns as "089 not applied"', () => {
    expect(isMissingColumn('42703')).toBe(true)
    expect(isMissingColumn('PGRST204')).toBe(true)
    expect(isMissingColumn('42P01')).toBe(false)
  })
})

describe('parsePlanWebsiteInput', () => {
  it('cleans the list and the heading', () => {
    expect(
      parsePlanWebsiteInput({
        features: ' Uno \n\n - Dos ',
        features_heading: '  Incluye  ',
        featured: true,
        contact_sales: true,
        show_on_website: false,
      }),
    ).toEqual({
      features: 'Uno\nDos',
      features_heading: 'Incluye',
      featured: true,
      contact_sales: true,
      show_on_website: false,
    })
  })

  it('falls back to the defaults', () => {
    expect(parsePlanWebsiteInput(null)).toEqual({
      features: null,
      features_heading: null,
      featured: false,
      contact_sales: false,
      show_on_website: true,
    })
  })
})

describe('withoutPrices', () => {
  it('drops the price and currency of every plan and add-on, keeping the rest', () => {
    const body = {
      plans: [{ id: 'p', name: 'Inicial', description: null, price: 49, currency: 'USD', billing_interval: 'month' as const,
        limits: { ai_replies_month: 1, max_users: 1, max_contacts: 1, broadcasts_month: 1, max_kb_documents: 1 },
        featured: false, contact_sales: false, features_heading: 'Incluye', features: [], modules: [], sector_modules_included: 0 }],
      addons: [{ id: 'a', name: 'Eventos', description: null, price: 29, currency: 'USD', is_sector: true, modules: [] }],
      migrated: true,
    }
    const out = withoutPrices(body)
    expect(out.plans[0]).not.toHaveProperty('price')
    expect(out.plans[0]).not.toHaveProperty('currency')
    expect(out.plans[0].name).toBe('Inicial')
    expect(out.addons[0]).not.toHaveProperty('price')
    expect(out.addons[0].is_sector).toBe(true)
    expect(out.migrated).toBe(true)
    expect(body.plans[0].price).toBe(49)
  })
})
