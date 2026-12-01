import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

const saveAgentSettings = vi.fn()
vi.mock('@/lib/ai/agent-settings', async (orig) => ({
  ...(await orig<typeof import('@/lib/ai/agent-settings')>()),
  saveAgentSettings: (...args: unknown[]) => saveAgentSettings(...args),
}))

import { applyAgentTemplate } from './apply-template'
import { renderAgentPrompt } from './agent-templates'

interface FakeOpts {
  row: Record<string, unknown> | null
  migrated?: boolean
}

/** Minimal ai_configs table: select(...).eq().maybeSingle() and update().eq(). */
function fakeDb({ row, migrated = true }: FakeOpts) {
  const updates: Record<string, unknown>[] = []
  const db = {
    from: () => ({
      select: (cols: string) => ({
        eq: () => ({
          maybeSingle: async () =>
            !migrated && cols.includes('agent_template')
              ? { data: null, error: { code: '42703', message: 'no column' } }
              : { data: row, error: null },
        }),
      }),
      update: (values: Record<string, unknown>) => ({
        eq: async () => {
          updates.push(values)
          return { error: null }
        },
      }),
    }),
  }
  return { db: db as unknown as SupabaseClient, updates }
}

const BASE_ROW = {
  auto_reply_enabled: false,
  auto_reply_max_per_conversation: 12,
  reply_delay_seconds: 5,
  temperature: 0.4,
}

beforeEach(() => {
  saveAgentSettings.mockReset()
  saveAgentSettings.mockResolvedValue({ ok: true })
})

describe('applyAgentTemplate (auto)', () => {
  it('a new account (no agent row) gets the template, on, with the defaults', async () => {
    const { db, updates } = fakeDb({ row: null })
    const out = await applyAgentTemplate(db, 'acc', { type: 'clinic', businessName: 'Clínica Sol', mode: 'auto' })
    expect(out).toMatchObject({ ok: true, applied: true })
    const settings = saveAgentSettings.mock.calls[0][3]
    expect(settings.system_prompt).toBe(renderAgentPrompt('clinic', {}, 'Clínica Sol'))
    expect(settings.is_active).toBe(true)
    expect(settings.auto_reply_enabled).toBe(true)
    expect(settings.temperature).toBe(0.7)
    expect(updates[0].agent_template).toMatchObject({ type: 'clinic', version: 1, business_name: 'Clínica Sol' })
  })

  it('never overwrites a hand-written prompt', async () => {
    const { db, updates } = fakeDb({ row: { ...BASE_ROW, system_prompt: 'Eres el bot de mi tienda.' } })
    const out = await applyAgentTemplate(db, 'acc', { type: 'store', businessName: 'T', mode: 'auto' })
    expect(out).toEqual({ ok: true, applied: false, reason: 'customized' })
    expect(saveAgentSettings).not.toHaveBeenCalled()
    expect(updates).toEqual([])
  })

  it('a type change re-renders the old template and keeps the owner answers and settings', async () => {
    const answers = { description: 'Vendemos ropa', tone: 'formal', emojis: 'none', shipping: 'Gratis' }
    const old = renderAgentPrompt('store', answers, 'Tienda')
    const { db } = fakeDb({
      row: {
        ...BASE_ROW,
        system_prompt: old,
        agent_template: { type: 'store', version: 1, business_name: 'Tienda', answers },
      },
    })
    const out = await applyAgentTemplate(db, 'acc', {
      type: 'general',
      businessName: 'Tienda Nueva',
      mode: 'auto',
      previous: { type: 'store', businessName: 'Tienda' },
    })
    expect(out).toMatchObject({ ok: true, applied: true })
    const settings = saveAgentSettings.mock.calls[0][3]
    expect(settings.system_prompt).toContain('Vendemos ropa')
    expect(settings.system_prompt).not.toContain('Gratis') // general has no shipping field
    expect(settings.system_prompt).toContain('Tienda Nueva')
    expect(settings.auto_reply_enabled).toBe(false)
    expect(settings.reply_delay_seconds).toBe(5)
    expect(settings.temperature).toBe(0.4)
  })

  it('before migration 092 the bare previous template still counts as untouched', async () => {
    const { db, updates } = fakeDb({
      row: { ...BASE_ROW, system_prompt: renderAgentPrompt('restaurant', {}, 'Viejo') },
      migrated: false,
    })
    const out = await applyAgentTemplate(db, 'acc', {
      type: 'restaurant',
      businessName: 'Nuevo',
      mode: 'auto',
      previous: { type: 'restaurant', businessName: 'Viejo' },
    })
    expect(out).toMatchObject({ ok: true, applied: true })
    expect(updates).toEqual([])
  })
})

describe('applyAgentTemplate (answers)', () => {
  it('always saves the owner answers, even over a hand-written prompt', async () => {
    const { db, updates } = fakeDb({ row: { ...BASE_ROW, system_prompt: 'A mano' } })
    const out = await applyAgentTemplate(db, 'acc', {
      type: 'events',
      businessName: 'Salón',
      mode: 'answers',
      answers: { description: 'Salón para 300', agent_name: 'Ana' },
      autoReply: true,
    })
    expect(out).toMatchObject({ ok: true, applied: true })
    const settings = saveAgentSettings.mock.calls[0][3]
    expect(settings.system_prompt).toContain('Eres Ana, asistente virtual de Salón.')
    expect(settings.auto_reply_enabled).toBe(true)
    expect((updates[0].agent_template as { answers: Record<string, string> }).answers.agent_name).toBe('Ana')
  })

  it('reports a failed save', async () => {
    saveAgentSettings.mockResolvedValue({ ok: false, code: 'migration_pending' })
    const { db } = fakeDb({ row: null })
    const out = await applyAgentTemplate(db, 'acc', { type: 'general', businessName: 'N', mode: 'answers', answers: {} })
    expect(out).toEqual({ ok: false, code: 'migration_pending' })
  })
})
