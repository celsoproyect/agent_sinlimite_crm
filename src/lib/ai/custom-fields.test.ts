import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  AI_DEAL_VALUE_FALLBACK_CAP,
  aiLeadStages,
  applyLeadCapture,
  clampLeadValue,
} from './custom-fields'

afterEach(() => vi.restoreAllMocks())

describe('aiLeadStages', () => {
  it('never offers a won stage to the model', () => {
    const roster = [
      { id: 's1', name: 'Nuevo', kind: 'open' as const },
      { id: 's2', name: 'Ganado', kind: 'won' as const },
      { id: 's3', name: 'Perdido', kind: 'lost' as const },
      { id: 's4', name: 'Won' },
    ]
    expect(aiLeadStages(roster).map((s) => s.name)).toEqual(['Nuevo', 'Perdido'])
  })
})

describe('clampLeadValue', () => {
  it('rejects non-finite and non-positive amounts', () => {
    expect(clampLeadValue({ amount: Number.NaN }, [])).toBeUndefined()
    expect(clampLeadValue({ amount: Number.POSITIVE_INFINITY }, [])).toBeUndefined()
    expect(clampLeadValue({ amount: -5 }, [])).toBeUndefined()
  })

  it('caps at 50 times the highest catalog price', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const catalog = [{ price: 100, currency: 'USD' }, { price: 20, currency: 'USD' }, { price: null }]
    expect(clampLeadValue({ amount: 5000, currency: 'USD' }, catalog)).toEqual({ amount: 5000, currency: 'USD' })
    expect(clampLeadValue({ amount: 5001, currency: 'USD' }, catalog)).toBeUndefined()
    expect(console.warn).toHaveBeenCalled()
  })

  it('falls back to 1,000,000 without catalog prices', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(clampLeadValue({ amount: AI_DEAL_VALUE_FALLBACK_CAP }, [])).toEqual({ amount: AI_DEAL_VALUE_FALLBACK_CAP })
    expect(clampLeadValue({ amount: AI_DEAL_VALUE_FALLBACK_CAP + 1 }, [])).toBeUndefined()
  })
})

describe('applyLeadCapture', () => {
  it('refuses a won stage without touching the database', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const from = vi.fn()
    await applyLeadCapture({ from } as unknown as SupabaseClient, {
      accountId: 'acct-1',
      contactId: 'c1',
      conversationId: 'conv-1',
      ownerUserId: 'u1',
      pipelineId: 'p1',
      stageRoster: [{ id: 's2', name: 'Ganado', kind: 'won' }],
      stage: 'Ganado',
      title: 'Ana',
    })
    expect(from).not.toHaveBeenCalled()
  })
})
