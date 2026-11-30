import { beforeEach, describe, expect, it, vi } from 'vitest'

// The query answers whatever the test sets; every builder method returns it.
let result: { data: unknown; error: { code: string; message?: string } | null }
const select = vi.fn()

vi.mock('@/lib/super-admin/admin-client', () => ({
  supabaseAdmin: () => ({
    from: () => {
      const q = {
        select: (cols: string) => {
          select(cols)
          return q
        },
        eq: () => Promise.resolve(result),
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
  beforeEach(() => select.mockClear())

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
    expect(body.plans[0]).toMatchObject({ id: 'p1', price: 49, featured: true, features: ['Uno'] })
    expect(select.mock.calls[0][0]).toContain('show_on_website')
  })

  it('answers no plans before migration 089, so the website keeps its own', async () => {
    result = { data: null, error: { code: '42703' } }
    const { GET } = await freshRoute()
    const body = await (await GET()).json()
    expect(body).toEqual({ plans: [], migrated: false })
  })

  it('caches the answer for a minute', async () => {
    result = { data: [], error: null }
    const { GET } = await freshRoute()
    await GET()
    await GET()
    expect(select).toHaveBeenCalledTimes(1)
  })

  it('answers the preflight', async () => {
    const { OPTIONS } = await freshRoute()
    const res = OPTIONS()
    expect(res.status).toBe(204)
    expect(res.headers.get('Access-Control-Allow-Methods')).toContain('GET')
  })
})
