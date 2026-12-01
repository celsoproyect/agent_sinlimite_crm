import { afterEach, describe, expect, it, vi } from 'vitest'

const logged: Record<string, unknown>[] = []

vi.mock('@/lib/auth/account', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/account')>('@/lib/auth/account')
  return {
    ...actual,
    requireRole: vi.fn(async () => ({ supabase: {}, accountId: 'acct-1', userId: 'user-1' })),
  }
})
vi.mock('@/lib/modules-server', () => ({ accountModuleEnabled: vi.fn(async () => true) }))
vi.mock('@/lib/automations/admin-client', () => ({ supabaseAdmin: () => ({}) }))
vi.mock('@/lib/whatsapp/embedded-signup', async () => {
  const actual = await vi.importActual<typeof import('@/lib/whatsapp/embedded-signup')>('@/lib/whatsapp/embedded-signup')
  return {
    ...actual,
    logSignupSession: vi.fn(async (_db: unknown, row: Record<string, unknown>) => {
      logged.push(row)
      return true
    }),
  }
})

import { POST } from './route'
import { accountModuleEnabled } from '@/lib/modules-server'

const post = (body: unknown) =>
  POST(
    new Request('http://localhost/api/whatsapp/embedded-signup/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )

afterEach(() => {
  logged.length = 0
  vi.clearAllMocks()
})

describe('POST /api/whatsapp/embedded-signup/session', () => {
  it('logs a funnel event with only the surface and the option', async () => {
    const res = await post({
      event: 'option_chosen',
      surface: 'onboarding',
      option: 'coexistence',
      // Anything else the browser sends is ignored (no personal data).
      waba_id: '123456789',
      error_message: 'Juan +1 809 555 0101',
    })
    expect(res.status).toBe(200)
    expect(logged).toEqual([
      { accountId: 'acct-1', userId: 'user-1', event: 'option_chosen', coexistence: true, currentStep: 'onboarding' },
    ])
  })

  it('accepts every UI event and drops an unknown surface', async () => {
    for (const event of ['step_viewed', 'connect_clicked', 'popup_blocked', 'meta_incomplete', 'skipped']) {
      expect((await post({ event, surface: 'somewhere' })).status).toBe(200)
    }
    expect(logged.map((r) => r.event)).toEqual(['step_viewed', 'connect_clicked', 'popup_blocked', 'meta_incomplete', 'skipped'])
    expect(logged.every((r) => r.currentStep === null && r.coexistence === false)).toBe(true)
  })

  it("keeps logging Meta's cancel with its step", async () => {
    await post({ event: 'cancel', current_step: 'PHONE_NUMBER_VERIFICATION' })
    expect(logged[0]).toMatchObject({ event: 'cancel', currentStep: 'PHONE_NUMBER_VERIFICATION' })
  })

  it('refuses server-only and unknown events', async () => {
    expect((await post({ event: 'completed' })).status).toBe(400)
    expect((await post({ event: 'nope' })).status).toBe(400)
    expect(logged).toHaveLength(0)
  })

  it('answers 403 when the module is off', async () => {
    ;(accountModuleEnabled as ReturnType<typeof vi.fn>).mockResolvedValueOnce(false)
    expect((await post({ event: 'step_viewed' })).status).toBe(403)
  })
})
