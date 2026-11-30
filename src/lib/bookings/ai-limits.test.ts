import { describe, expect, it } from 'vitest'
import { aiBookingCapMessage, cleanBookingText, normalizeBookingPhone, stripUrls } from './ai-limits'

describe('cleanBookingText', () => {
  it('collapses line breaks and control characters and caps the length', () => {
    expect(cleanBookingText('Corte\n\ny\tbarba\u0000', 80)).toBe('Corte y barba')
    expect(cleanBookingText('x'.repeat(500), 80)).toHaveLength(80)
    expect(cleanBookingText(42, 80)).toBe('')
  })

  it('removes links only when asked', () => {
    expect(cleanBookingText('Corte https://evil.example/x gratis', 80, { stripLinks: true })).toBe('Corte gratis')
    expect(cleanBookingText('Ana visita bit.ly/abc', 80, { stripLinks: true })).toBe('Ana visita')
    expect(cleanBookingText('Notas: www.algo.com', 300)).toBe('Notas: www.algo.com')
  })
})

describe('stripUrls', () => {
  it('keeps ordinary names and titles', () => {
    expect(stripUrls('Dr. Pérez')).toBe('Dr. Pérez')
    expect(stripUrls('María J. Gómez')).toBe('María J. Gómez')
  })
})

describe('normalizeBookingPhone', () => {
  it('keeps 7 to 15 digits only', () => {
    expect(normalizeBookingPhone('+1 (809) 555-1234')).toBe('18095551234')
    expect(normalizeBookingPhone('123')).toBe('')
    expect(normalizeBookingPhone('1'.repeat(16))).toBe('')
    expect(normalizeBookingPhone(null)).toBe('')
  })
})

describe('aiBookingCapMessage', () => {
  const rows = [
    { contact_id: 'c1', customer_phone: '8095551234' },
    { contact_id: 'c1', customer_phone: '8095551234' },
    { contact_id: 'c2', customer_phone: '8095551234' },
  ]

  it('allows a booking under the cap', () => {
    expect(aiBookingCapMessage(rows.slice(0, 2), { contactId: 'c1', customerPhone: '8095551234' })).toBeNull()
  })

  it('stops a contact or a phone with 3 upcoming AI bookings', () => {
    expect(aiBookingCapMessage(rows, { contactId: 'c3', customerPhone: '+1 809 555 1234' })).toMatch(/^limit_reached/)
    expect(aiBookingCapMessage([...rows, { contact_id: 'c1', customer_phone: null }], { contactId: 'c1' })).toMatch(
      /^limit_reached/,
    )
  })

  it('ignores sample rows', () => {
    const samples = rows.map((r) => ({ ...r, is_sample: true }))
    expect(aiBookingCapMessage(samples, { contactId: 'c1', customerPhone: '8095551234' })).toBeNull()
  })
})
