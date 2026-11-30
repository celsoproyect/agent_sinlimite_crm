import { describe, it, expect } from 'vitest'

import { businessTypeModules, isBusinessType, usesAppointmentAgenda } from './business-types'
import { cleanText, generatePassword, normalizeEmail, trialExpiry } from './provision'
import { parseTurnstileResponse } from './turnstile'
import { pickSignupPlan, planSlug } from './signup-plans'
import { planModules } from '@/lib/plans/limits'

describe('businessTypeModules', () => {
  it('leaves the verticals alone for general or no type', () => {
    expect(businessTypeModules('general')).toEqual({})
    expect(businessTypeModules(null)).toEqual({})
  })

  it('turns on its own vertical and off the others', () => {
    expect(businessTypeModules('restaurant')).toEqual({
      clinic: false,
      restaurant: true,
      waitlist: true,
      events: false,
      properties: false,
    })
    expect(businessTypeModules('real_estate').properties).toBe(true)
    expect(businessTypeModules('real_estate').clinic).toBe(false)
  })

  it('turns every vertical off for appointments and stores', () => {
    expect(Object.values(businessTypeModules('store')).every((v) => v === false)).toBe(true)
  })
})

describe('isBusinessType / usesAppointmentAgenda', () => {
  it('accepts only known types', () => {
    expect(isBusinessType('clinic')).toBe(true)
    expect(isBusinessType('spa')).toBe(false)
    expect(isBusinessType(undefined)).toBe(false)
  })

  it('asks for appointment hours only where the agenda is used', () => {
    expect(usesAppointmentAgenda('clinic')).toBe(true)
    expect(usesAppointmentAgenda(null)).toBe(true)
    expect(usesAppointmentAgenda('restaurant')).toBe(false)
    expect(usesAppointmentAgenda('store')).toBe(false)
  })
})

describe('planModules with a business type', () => {
  const NOW = new Date('2026-11-29T12:00:00Z')

  it('applies the type over the plan', () => {
    const out = planModules({ clinic: true, restaurant: true }, [], NOW, 'clinic')
    expect(out.clinic).toBe(true)
    expect(out.restaurant).toBe(false)
  })

  it('lets a module extra win over the type', () => {
    const out = planModules({}, [
      {
        id: 'x',
        account_id: 'a',
        resource: 'module',
        module_key: 'restaurant',
        amount: null,
        period: 'permanent',
        starts_at: '2026-01-01T00:00:00Z',
        ends_at: null,
        note: null,
        created_at: '2026-01-01T00:00:00Z',
      } as never,
    ], NOW, 'clinic')
    expect(out.restaurant).toBe(true)
  })

  it('keeps the plan when there is no type', () => {
    expect(planModules({ clinic: true }, [], NOW, null).clinic).toBe(true)
  })
  // Option a (migration 090): the type no longer gives its sector module away.
  it('does not switch the own sector module on when the plan includes none', () => {
    const out = planModules({}, [], NOW, 'restaurant', { sectorIncluded: 0 })
    expect(out.restaurant).toBe(false)
    expect(out.clinic).toBe(false)
  })

  it('keeps the pre-090 rule when the plan has no sector count yet', () => {
    expect(planModules({}, [], NOW, 'restaurant').restaurant).toBe(true)
  })

  it('switches it on when the plan includes a sector module', () => {
    const out = planModules({}, [], NOW, 'restaurant', { sectorIncluded: 1 })
    expect(out.restaurant).toBe(true)
    expect(out.waitlist).toBe(true)
    expect(out.events).toBe(false)
  })

  it('turns on every module of an add-on extra', () => {
    const extra = {
      id: 'x',
      resource: 'module',
      quantity: 0,
      module_key: 'restaurant',
      addon_id: 'addon-1',
      price: 29,
      currency: 'USD',
      expires_at: null,
      note: null,
      created_at: '2026-01-01T00:00:00Z',
    } as const
    const out = planModules({}, [extra], NOW, 'general', {
      addons: [{ id: 'addon-1', modules: ['restaurant', 'waitlist'] }],
    })
    expect(out.restaurant).toBe(true)
    expect(out.waitlist).toBe(true)
  })
})

describe('businessTypeModules without the own module', () => {
  it('only switches the other verticals off', () => {
    const out = businessTypeModules('events', { includeOwn: false })
    expect(out.events).toBeUndefined()
    expect(out.restaurant).toBe(false)
    expect(out.clinic).toBe(false)
  })
})

describe('provision helpers', () => {
  it('ends a trial at the end of the business day', () => {
    // 2026-11-29 08:00 in Santo Domingo + 14 days → the end of 2026-12-13 (midnight -04:00)
    expect(trialExpiry(14, new Date('2026-11-29T12:00:00Z'))).toBe('2026-12-14T04:00:00.000Z')
  })

  it('counts days from the business date, not UTC', () => {
    // 01:00 UTC on the 30th is still the 29th in Santo Domingo.
    expect(trialExpiry(1, new Date('2026-11-30T01:00:00Z'))).toBe('2026-12-01T04:00:00.000Z')
  })

  it('normalizes emails and text', () => {
    expect(normalizeEmail('  Ana@Example.COM ')).toBe('ana@example.com')
    expect(normalizeEmail(42)).toBe('')
    expect(cleanText('  Mi   negocio \n ')).toBe('Mi negocio')
    expect(cleanText('x'.repeat(200)).length).toBe(120)
  })

  it('generates readable passwords', () => {
    const pw = generatePassword()
    expect(pw).toHaveLength(12)
    expect(pw).not.toMatch(/[0O1lI]/)
  })
})

describe('parseTurnstileResponse', () => {
  it('reads success and error codes', () => {
    expect(parseTurnstileResponse({ success: true })).toEqual({ ok: true, codes: [] })
    expect(parseTurnstileResponse({ success: false, 'error-codes': ['invalid-input-response', 3] })).toEqual({
      ok: false,
      codes: ['invalid-input-response'],
    })
  })

  it('fails closed on garbage', () => {
    expect(parseTurnstileResponse(null).ok).toBe(false)
    expect(parseTurnstileResponse({ success: 'true' }).ok).toBe(false)
  })
})

describe('pickSignupPlan', () => {
  const plans = [
    { id: 'a1', name: 'Inicial', price: 49, currency: 'USD', billing_interval: 'month' },
    { id: 'b2', name: 'Profesional', price: 99, currency: 'USD', billing_interval: 'month' },
    { id: 'c3', name: 'Negocio Plus', price: 199, currency: 'USD', billing_interval: 'month' },
  ]

  it('matches by name, ignoring case, accents and spaces', () => {
    expect(pickSignupPlan(plans, 'inicial')?.id).toBe('a1')
    expect(pickSignupPlan(plans, 'PROFESIONAL')?.id).toBe('b2')
    expect(pickSignupPlan(plans, 'negocio-plus')?.id).toBe('c3')
    expect(planSlug('Módulo Único')).toBe('modulo-unico')
  })

  it('matches by id', () => {
    expect(pickSignupPlan(plans, 'b2')?.name).toBe('Profesional')
  })

  it('returns null for unknown or empty values', () => {
    expect(pickSignupPlan(plans, 'gratis')).toBeNull()
    expect(pickSignupPlan(plans, '')).toBeNull()
    expect(pickSignupPlan(plans, null)).toBeNull()
    expect(pickSignupPlan(plans, 42)).toBeNull()
  })
})
