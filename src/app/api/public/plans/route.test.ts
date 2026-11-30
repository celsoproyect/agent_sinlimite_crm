import { beforeEach, describe, expect, it, vi } from 'vitest'

// Each table answers whatever the test sets. `plansResults` is consumed in
// order (the route retries without the 090 column), the last one repeats.
type Result = { data: unknown; error: { code: string; message?: string } | null }
let result: Result
let plansResults: Result[] = []
let addonsResult: Result = { data: [], error: null }
const select = vi.fn()

vi.mock('@/lib/super-admin/admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      const q = {
        select: (cols: string) => {
          select(table, cols)
          return q
        },
        eq: () => {
          if (table === 'plan_addons') return Promise.resolve(addonsResult)
          return Promise.resolve(plansResults.length > 1 ? plansResults.shift()! : (plansResults[0] ?? result))
        },
      }
      return q
    },
  }),
}))

async function freshRoute() {
  vi.resetModules()
  return import('./route')
}

describe('GET /api/public/plans', () => {
  beforeEach(() => {
    select.mockClear()
    plansResults = []
    addonsResult = { data: [], error: null }
  })

  it('answers the website plans to any origin', async () => {
    result = {
      data: [
        {
          id: 'p1', name: 'Inicial', description: null, price: '49', currency: 'USD',
          billing_interval: 'month', ai_replies_month: 1500, max_users: 2, max_contacts: 2000,
          broadcasts_month: 500, max_kb_documents: 10, modules: {}, is_active: true, sort_order: 1,
          features: 'Uno', features_heading: null, featured: true, contact_sales: false, show_on_website: true,
        },
        {
          id: 'p2', name: 'Oculto', description: null, price: 1, currency: 'USD',
          billing_interval: 'month', ai_replies_month: null, max_users: null, max_contacts: null,
          broadcasts_month: null, max_kb_documents: null, modules: {}, is_active: true, sort_order: 2,
          features: null, features_heading: null, featured: false, contact_sales: false, show_on_website: false,
        },
      ],
      error: null,
    }
    const { GET } = await freshRoute()
    const res = await GET()
    expect(res.status).toBe(200)
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*')
    const body = await res.json()
    expect(body.migrated).toBe(true)
    expect(body.plans).toHaveLength(1)
    expect(body.plans[0]).toMatchObject({ id: 'p1', featured: true, features: ['Uno'] })
    // Quote mode (PUBLISH_PRICES = false): no price leaves the server.
    expect(body.plans[0]).not.toHaveProperty('price')
    expect(body.plans[0]).not.toHaveProperty('currency')
    expect(select.mock.calls[0][1]).toContain('show_on_website')
    expect(select.mock.calls[0][1]).toContain('sector_modules_included')
    expect(body.plans[0].sector_modules_included).toBe(0)
    expect(body.addons).toEqual([])
  })

  it('answers the add-ons for the website and the sector modules each plan includes', async () => {
    result = {
      data: [
        {
          id: 'p3', name: 'Negocio', description: null, price: 199, currency: 'USD',
          billing_interval: 'month', ai_replies_month: null, max_users: null, max_contacts: null,
          broadcasts_month: null, max_kb_documents: null, modules: {}, is_active: true, sort_order: 3,
          features: null, features_heading: null, featured: false, contact_sales: true,
          show_on_website: true, sector_modules_included: 1,
        },
      ],
      error: null,
    }
    addonsResult = {
      data: [
        { id: 'a2', name: 'Eventos', description: 'Salones', modules: ['events'], price: '29', currency: 'USD', is_sector: true, is_active: true, show_on_website: true, sort_order: 2 },
        { id: 'a1', name: 'Restaurante', description: null, modules: ['restaurant', 'waitlist'], price: 29, currency: 'USD', is_sector: true, is_active: true, show_on_website: true, sort_order: 1 },
        { id: 'a3', name: 'Inmobiliaria', description: null, modules: ['properties'], price: 29, currency: 'USD', is_sector: true, is_active: true, show_on_website: false, sort_order: 3 },
      ],
      error: null,
    }
    const { GET } = await freshRoute()
    const body = await (await GET()).json()
    expect(body.plans[0].sector_modules_included).toBe(1)
    expect(body.addons.map((a: { name: string }) => a.name)).toEqual(['Restaurante', 'Eventos'])
    expect(body.addons[1]).toMatchObject({ modules: ['events'], is_sector: true })
    expect(body.addons[1]).not.toHaveProperty('price')
  })

  it('keeps answering plans before migration 090', async () => {
    const plan = {
      id: 'p1', name: 'Inicial', description: null, price: 49, currency: 'USD',
      billing_interval: 'month', ai_replies_month: 1500, max_users: 2, max_contacts: 2000,
      broadcasts_month: 500, max_kb_documents: 10, modules: {}, is_active: true, sort_order: 1,
      features: null, features_heading: null, featured: false, contact_sales: false, show_on_website: true,
    }
    plansResults = [{ data: null, error: { code: '42703' } }, { data: [plan], error: null }]
    addonsResult = { data: null, error: { code: '42P01' } }
    const { GET } = await freshRoute()
    const body = await (await GET()).json()
    expect(body.migrated).toBe(true)
    expect(body.plans).toHaveLength(1)
    expect(body.plans[0].sector_modules_included).toBe(0)
    expect(body.addons).toEqual([])
    expect(select.mock.calls[1][1]).not.toContain('sector_modules_included')
  })

  it('answers no plans before migration 089, so the website keeps its own', async () => {
    result = { data: null, error: { code: '42703' } }
    const { GET } = await freshRoute()
    const body = await (await GET()).json()
    expect(body).toEqual({ plans: [], addons: [], migrated: false })
  })

  it('caches the answer for a minute', async () => {
    result = { data: [], error: null }
    const { GET } = await freshRoute()
    await GET()
    await GET()
    // One plans query + one add-ons query, only the first time.
    expect(select).toHaveBeenCalledTimes(2)
  })

  it('answers the preflight', async () => {
    const { OPTIONS } = await freshRoute()
    const res = OPTIONS()
    expect(res.status).toBe(204)
    expect(res.headers.get('Access-Control-Allow-Methods')).toContain('GET')
  })
})
