import { describe, expect, it } from 'vitest'

import { createFakeDb } from '@/lib/comments/fake-db'
import { humanTookOver } from './human-takeover'

describe('humanTookOver', () => {
  const db = (row: Record<string, unknown>) => createFakeDb({ conversations: [{ id: 'c1', ...row }] }).db

  it('is false while the AI still owns the chat', async () => {
    expect(await humanTookOver(db({ assigned_agent_id: null, ai_autoreply_disabled: false }), 'c1')).toBe(false)
  })

  it('is true once the owner answered from the WhatsApp Business app (AI paused)', async () => {
    expect(await humanTookOver(db({ assigned_agent_id: null, ai_autoreply_disabled: true }), 'c1')).toBe(true)
  })

  it('is true once a teammate is assigned', async () => {
    expect(await humanTookOver(db({ assigned_agent_id: 'u1', ai_autoreply_disabled: false }), 'c1')).toBe(true)
  })

  it('is true when the conversation cannot be read', async () => {
    expect(await humanTookOver(db({}), 'missing')).toBe(true)
  })
})
