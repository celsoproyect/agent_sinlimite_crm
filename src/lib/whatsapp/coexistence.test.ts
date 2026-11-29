import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createFakeDb } from '@/lib/comments/fake-db'
import {
  HISTORY_DECLINED_CODE,
  handleAccountUpdate,
  handleHistory,
  handleMessageEcho,
  handleStateSync,
  isCoexistenceField,
} from './coexistence'

const CONFIG = { account_id: 'acc-1', user_id: 'user-1', phone_number_id: 'PN1' }
const BUSINESS = '18095550100'
const CUSTOMER = '18095550199'

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

function seeded() {
  const fake = createFakeDb({
    contacts: [{ id: 'c-1', account_id: 'acc-1', phone: CUSTOMER, name: 'Ana' }],
    conversations: [
      { id: 'conv-1', account_id: 'acc-1', contact_id: 'c-1', created_at: '2026-01-01T00:00:00Z', ai_autoreply_disabled: false },
    ],
    messages: [],
  })
  return fake
}

describe('coexistence fields', () => {
  it('knows the three extra webhook fields', () => {
    expect(isCoexistenceField('smb_message_echoes')).toBe(true)
    expect(isCoexistenceField('smb_app_state_sync')).toBe(true)
    expect(isCoexistenceField('history')).toBe(true)
    expect(isCoexistenceField('messages')).toBe(false)
  })
})

describe('handleMessageEcho', () => {
  it('saves a reply typed in the WhatsApp Business app as an agent message and pauses the AI', async () => {
    const fake = seeded()
    const out = await handleMessageEcho(fake.db, CONFIG, {
      id: 'wamid.APP1',
      from: BUSINESS,
      to: CUSTOMER,
      timestamp: '1764000000',
      type: 'text',
      text: { body: 'Hola, te atiendo yo' },
    })
    expect(out).toBe('saved')
    expect(fake.tables.messages).toHaveLength(1)
    expect(fake.tables.messages[0]).toMatchObject({
      conversation_id: 'conv-1',
      sender_type: 'agent',
      content_text: 'Hola, te atiendo yo',
      message_id: 'wamid.APP1',
      status: 'sent',
    })
    expect(fake.tables.conversations[0]).toMatchObject({
      ai_autoreply_disabled: true,
      last_message_text: 'Hola, te atiendo yo',
    })
  })

  it('skips echoes of messages the CRM itself sent', async () => {
    const fake = seeded()
    fake.tables.messages.push({ id: 'm-1', conversation_id: 'conv-1', message_id: 'wamid.OURS', sender_type: 'agent' })
    const out = await handleMessageEcho(fake.db, CONFIG, {
      id: 'wamid.OURS',
      to: CUSTOMER,
      timestamp: '1764000000',
      type: 'text',
      text: { body: 'x' },
    })
    expect(out).toBe('ours')
    expect(fake.tables.messages).toHaveLength(1)
    expect(fake.tables.conversations[0].ai_autoreply_disabled).toBe(false)
  })

  it('creates the contact and the conversation for a chat the CRM never saw', async () => {
    const fake = createFakeDb({ contacts: [], conversations: [], messages: [] })
    const out = await handleMessageEcho(fake.db, CONFIG, {
      id: 'wamid.NEW',
      to: '18095550777',
      timestamp: '1764000000',
      type: 'image',
      image: { id: 'media-1', caption: 'Catálogo' },
    })
    expect(out).toBe('saved')
    expect(fake.tables.contacts[0]).toMatchObject({ account_id: 'acc-1', phone: '18095550777' })
    expect(fake.tables.conversations[0]).toMatchObject({ account_id: 'acc-1', ai_autoreply_disabled: true })
    expect(fake.tables.messages[0].sender_type).toBe('agent')
  })

  it('uses the media parser when there is one', async () => {
    const fake = seeded()
    await handleMessageEcho(
      fake.db,
      CONFIG,
      { id: 'wamid.IMG', to: CUSTOMER, timestamp: '1764000000', type: 'image', image: { id: 'm' } },
      {
        parseContent: async () => ({
          contentType: 'image',
          contentText: null,
          mediaUrl: 'https://x.supabase.co/img.jpg',
          mediaType: 'image/jpeg',
        }),
      },
    )
    expect(fake.tables.messages[0]).toMatchObject({ content_type: 'image', media_url: 'https://x.supabase.co/img.jpg' })
  })

  it('never touches another account with the same customer phone', async () => {
    const fake = seeded()
    fake.tables.contacts.push({ id: 'c-2', account_id: 'acc-2', phone: CUSTOMER, name: 'Ana B' })
    fake.tables.conversations.push({ id: 'conv-2', account_id: 'acc-2', contact_id: 'c-2', ai_autoreply_disabled: false })
    await handleMessageEcho(fake.db, CONFIG, { id: 'wamid.X', to: CUSTOMER, timestamp: '1764000000', type: 'text', text: { body: 'hi' } })
    const other = fake.tables.conversations.find((c) => c.id === 'conv-2')
    expect(other?.ai_autoreply_disabled).toBe(false)
    expect(fake.tables.messages.every((m) => m.conversation_id === 'conv-1')).toBe(true)
  })
})

describe('handleStateSync', () => {
  it('adds app contacts, fills a placeholder name and never deletes', async () => {
    const fake = createFakeDb({
      contacts: [
        { id: 'c-1', account_id: 'acc-1', phone: CUSTOMER, name: CUSTOMER },
        { id: 'c-9', account_id: 'acc-1', phone: '18095550999', name: 'Pedro' },
      ],
    })
    const res = await handleStateSync(fake.db, CONFIG, [
      { type: 'contact', action: 'add', contact: { full_name: 'Ana García', phone_number: CUSTOMER } },
      { type: 'contact', action: 'add', contact: { first_name: 'Luis', phone_number: '18095550123' } },
      { type: 'contact', action: 'remove', contact: { phone_number: '18095550999' } },
    ])
    expect(res).toEqual({ upserted: 2, skipped: 1 })
    expect(fake.tables.contacts.find((c) => c.id === 'c-1')?.name).toBe('Ana García')
    expect(fake.tables.contacts.find((c) => c.phone === '18095550123')?.name).toBe('Luis')
    expect(fake.tables.contacts.find((c) => c.id === 'c-9')).toBeTruthy()
  })

  it('keeps a name the team typed', async () => {
    const fake = createFakeDb({ contacts: [{ id: 'c-1', account_id: 'acc-1', phone: CUSTOMER, name: 'Ana (VIP)' }] })
    await handleStateSync(fake.db, CONFIG, [
      { type: 'contact', action: 'add', contact: { full_name: 'Ana G', phone_number: CUSTOMER } },
    ])
    expect(fake.tables.contacts[0].name).toBe('Ana (VIP)')
  })
})

describe('handleHistory', () => {
  it('imports both sides of past chats, once, without touching the AI switch', async () => {
    const fake = seeded()
    fake.tables.whatsapp_config = [{ id: 'cfg', account_id: 'acc-1', phone_number_id: 'PN1', history_sync_status: 'importing' }]
    const chunk = {
      metadata: { phase: 2, chunk_order: 1, progress: 100 },
      threads: [
        {
          id: CUSTOMER,
          messages: [
            { id: 'wamid.H1', from: CUSTOMER, timestamp: '1760000000', type: 'text', text: { body: '¿Precio?' } },
            {
              id: 'wamid.H2',
              from: BUSINESS,
              timestamp: '1760000100',
              type: 'text',
              text: { body: 'RD$500' },
              history_context: { status: 'READ' },
            },
          ],
        },
      ],
    }
    const res = await handleHistory(fake.db, CONFIG, '+1 809-555-0100', [chunk])
    expect(res).toMatchObject({ imported: 2, threads: 1, done: true, declined: false })
    const [m1, m2] = fake.tables.messages
    expect(m1).toMatchObject({ sender_type: 'customer', content_text: '¿Precio?' })
    expect(m2).toMatchObject({ sender_type: 'agent', content_text: 'RD$500', status: 'read' })
    expect(fake.tables.conversations[0].ai_autoreply_disabled).toBe(false)
    expect(fake.tables.whatsapp_config[0].history_sync_status).toBe('done')

    const again = await handleHistory(fake.db, CONFIG, BUSINESS, [chunk])
    expect(again.imported).toBe(0)
    expect(fake.tables.messages).toHaveLength(2)
  })

  it('records a declined history share', async () => {
    const fake = seeded()
    fake.tables.whatsapp_config = [{ id: 'cfg', account_id: 'acc-1', phone_number_id: 'PN1' }]
    const res = await handleHistory(fake.db, CONFIG, BUSINESS, [
      { errors: [{ code: HISTORY_DECLINED_CODE, title: 'History sync declined' }] },
    ])
    expect(res.declined).toBe(true)
    expect(fake.tables.whatsapp_config[0].history_sync_status).toBe('declined')
    expect(fake.tables.messages).toHaveLength(0)
  })
})

describe('handleAccountUpdate', () => {
  it('records the event and disconnects only Embedded Signup rows on offboarding', async () => {
    const fake = createFakeDb({
      whatsapp_config: [
        { id: 'es', account_id: 'acc-1', waba_id: 'W1', status: 'connected', connection_mode: 'embedded' },
        { id: 'own', account_id: 'acc-0', waba_id: 'W1', status: 'connected', connection_mode: 'manual' },
        { id: 'other', account_id: 'acc-2', waba_id: 'W2', status: 'connected', connection_mode: 'embedded' },
      ],
    })
    const res = await handleAccountUpdate(fake.db, 'W1', { event: 'PARTNER_REMOVED', waba_info: { waba_id: 'W1' } })
    expect(res).toEqual({ event: 'PARTNER_REMOVED', disconnected: 1 })
    const byId = Object.fromEntries(fake.tables.whatsapp_config.map((r) => [r.id, r]))
    expect(byId.es).toMatchObject({ status: 'disconnected', account_event: 'PARTNER_REMOVED' })
    expect(byId.own).toMatchObject({ status: 'connected', account_event: 'PARTNER_REMOVED' })
    expect(byId.other).toMatchObject({ status: 'connected' })
    expect(byId.other.account_event).toBeUndefined()
  })

  it('only records a non-offboarding event', async () => {
    const fake = createFakeDb({
      whatsapp_config: [{ id: 'es', account_id: 'acc-1', waba_id: 'W1', status: 'connected', connection_mode: 'embedded' }],
    })
    const res = await handleAccountUpdate(fake.db, 'W1', { event: 'VERIFIED_ACCOUNT' })
    expect(res.disconnected).toBe(0)
    expect(fake.tables.whatsapp_config[0]).toMatchObject({ status: 'connected', account_event: 'VERIFIED_ACCOUNT' })
  })

  it('does nothing before migration 087', async () => {
    const fake = createFakeDb({
      whatsapp_config: [{ id: 'es', account_id: 'acc-1', waba_id: 'W1', status: 'connected' }],
    })
    fake.missingColumns.whatsapp_config = ['account_event', 'connection_mode']
    const res = await handleAccountUpdate(fake.db, 'W1', { event: 'PARTNER_REMOVED' })
    expect(res.disconnected).toBe(0)
    expect(fake.tables.whatsapp_config[0].status).toBe('connected')
  })
})
