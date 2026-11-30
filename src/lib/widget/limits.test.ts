import { beforeEach, describe, expect, it } from 'vitest'

import { __resetRateLimitForTests, envRateLimit, RATE_LIMITS } from '@/lib/rate-limit'
import {
  businessDayStart,
  checkWidgetIpLimits,
  checkWidgetNewVisitorLimits,
  widgetAiDailyBudget,
  WIDGET_AI_REPLIES_PER_CONTACT_DAY,
} from './limits'

const KEY = '11111111-2222-3333-4444-555555555555'

beforeEach(() => __resetRateLimitForTests())

describe('checkWidgetIpLimits', () => {
  it('allows up to the per-minute budget per IP, then refuses', () => {
    for (let i = 0; i < RATE_LIMITS.widgetIpMessage.limit; i++) {
      expect(checkWidgetIpLimits(KEY, '203.0.113.9', {})).toBeNull()
    }
    const refused = checkWidgetIpLimits(KEY, '203.0.113.9', {})
    expect(refused?.success).toBe(false)
    // Another IP is unaffected.
    expect(checkWidgetIpLimits(KEY, '198.51.100.7', {})).toBeNull()
  })

  it('takes an env override and can be switched off', () => {
    const env = { WIDGET_IP_MESSAGES_PER_MINUTE: '2' }
    expect(checkWidgetIpLimits(KEY, 'a', env)).toBeNull()
    expect(checkWidgetIpLimits(KEY, 'a', env)).toBeNull()
    expect(checkWidgetIpLimits(KEY, 'a', env)?.success).toBe(false)

    const off = { WIDGET_IP_MESSAGES_PER_MINUTE: '0', WIDGET_IP_MESSAGES_PER_DAY: 'off' }
    for (let i = 0; i < 50; i++) expect(checkWidgetIpLimits(KEY, 'b', off)).toBeNull()
  })

  it('enforces the daily budget too', () => {
    const env = { WIDGET_IP_MESSAGES_PER_MINUTE: 'off', WIDGET_IP_MESSAGES_PER_DAY: '3' }
    for (let i = 0; i < 3; i++) expect(checkWidgetIpLimits(KEY, 'c', env)).toBeNull()
    expect(checkWidgetIpLimits(KEY, 'c', env)?.success).toBe(false)
  })
})

describe('checkWidgetNewVisitorLimits', () => {
  it('caps new visitors per IP', () => {
    for (let i = 0; i < RATE_LIMITS.widgetNewVisitorIp.limit; i++) {
      expect(checkWidgetNewVisitorLimits(KEY, 'ip1', {})).toBeNull()
    }
    expect(checkWidgetNewVisitorLimits(KEY, 'ip1', {})?.success).toBe(false)
  })

  it('caps new visitors per widget across IPs', () => {
    const env = { WIDGET_NEW_VISITORS_PER_HOUR: '5' }
    for (let i = 0; i < 5; i++) expect(checkWidgetNewVisitorLimits(KEY, `ip-${i}`, env)).toBeNull()
    expect(checkWidgetNewVisitorLimits(KEY, 'ip-new', env)?.success).toBe(false)
    // A different widget has its own budget.
    expect(
      checkWidgetNewVisitorLimits('99999999-2222-3333-4444-555555555555', 'ip-new', env),
    ).toBeNull()
  })
})

describe('widgetAiDailyBudget', () => {
  it('defaults, overrides and switches off', () => {
    expect(widgetAiDailyBudget({})).toBe(WIDGET_AI_REPLIES_PER_CONTACT_DAY)
    expect(widgetAiDailyBudget({ WIDGET_AI_REPLIES_PER_CONTACT_DAY: '10' })).toBe(10)
    expect(widgetAiDailyBudget({ WIDGET_AI_REPLIES_PER_CONTACT_DAY: '0' })).toBeNull()
    expect(widgetAiDailyBudget({ WIDGET_AI_REPLIES_PER_CONTACT_DAY: 'nope' })).toBe(
      WIDGET_AI_REPLIES_PER_CONTACT_DAY,
    )
  })
})

describe('businessDayStart', () => {
  it('is midnight in Santo Domingo (UTC-4)', () => {
    expect(businessDayStart(new Date('2026-11-30T03:00:00Z')).toISOString()).toBe(
      '2026-11-29T04:00:00.000Z',
    )
    expect(businessDayStart(new Date('2026-11-30T15:00:00Z')).toISOString()).toBe(
      '2026-11-30T04:00:00.000Z',
    )
  })
})

describe('envRateLimit', () => {
  it('keeps the default for blank/invalid values', () => {
    const base = { limit: 7, windowMs: 1000 }
    expect(envRateLimit(base, 'X', {})).toEqual(base)
    expect(envRateLimit(base, 'X', { X: 'abc' })).toEqual(base)
    expect(envRateLimit(base, 'X', { X: '-3' })).toEqual(base)
    expect(envRateLimit(base, 'X', { X: '12' })).toEqual({ limit: 12, windowMs: 1000 })
    expect(envRateLimit(base, 'X', { X: 'off' })).toBeNull()
  })
})
