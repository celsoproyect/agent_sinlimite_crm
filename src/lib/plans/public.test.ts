import { describe, it, expect } from 'vitest'

import { parsePlanWebsiteInput } from './parse'
import {
  featureLines,
  isMissingColumn,
  normalizePlanWebsite,
  toPublicPlan,
  websitePlans,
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
