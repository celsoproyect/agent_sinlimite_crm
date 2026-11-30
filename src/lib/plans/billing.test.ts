import { describe, it, expect } from 'vitest'

import { accountBilling } from './billing'
import type { AccountExtra } from './types'

const NOW = new Date('2026-11-30T12:00:00Z')

function extra(over: Partial<AccountExtra>): AccountExtra {
  return {
    id: 'e1',
    resource: 'module',
    quantity: 0,
    module_key: 'restaurant',
    expires_at: null,
    note: null,
    created_at: '2026-11-01T00:00:00Z',
    addon_id: null,
    price: null,
    currency: null,
    ...over,
  }
}

const PLAN = { name: 'Profesional', price: 99, currency: 'USD', billing_interval: 'month' as const }

describe('accountBilling', () => {
  it('adds priced add-ons to the plan', () => {
    const bill = accountBilling(
      PLAN,
      [extra({ id: 'a', addon_id: 'r', price: 29, currency: 'USD' })],
      [{ id: 'r', name: 'Restaurante', currency: 'USD' }],
      NOW,
    )
    expect(bill.lines).toEqual([
      { kind: 'plan', name: 'Profesional', amount: 99, currency: 'USD', interval: 'month' },
      { kind: 'extra', name: 'Restaurante', extra_id: 'a', amount: 29, currency: 'USD', interval: 'month' },
    ])
    expect(bill.totals).toEqual([{ currency: 'USD', interval: 'month', amount: 128 }])
  })

  it('leaves out gifts, $0 extras and expired ones', () => {
    const bill = accountBilling(
      PLAN,
      [
        extra({ id: 'gift' }),
        extra({ id: 'zero', price: 0 }),
        extra({ id: 'old', price: 29, expires_at: '2026-11-01T04:00:00Z' }),
      ],
      [],
      NOW,
    )
    expect(bill.lines).toHaveLength(1)
    expect(bill.totals).toEqual([{ currency: 'USD', interval: 'month', amount: 99 }])
  })

  it('keeps a yearly plan and monthly add-ons apart', () => {
    const bill = accountBilling(
      { ...PLAN, price: 999, billing_interval: 'year' },
      [extra({ price: 29.5, currency: 'USD' })],
      [],
      NOW,
    )
    expect(bill.totals).toEqual([
      { currency: 'USD', interval: 'year', amount: 999 },
      { currency: 'USD', interval: 'month', amount: 29.5 },
    ])
  })

  it('bills extras even without a plan', () => {
    const bill = accountBilling(null, [extra({ price: 10, currency: 'DOP' })], [], NOW)
    expect(bill.totals).toEqual([{ currency: 'DOP', interval: 'month', amount: 10 }])
  })
})
