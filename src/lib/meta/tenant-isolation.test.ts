// Multi-tenant isolation for the Meta channels: a webhook is routed to
// one CRM account only by the id Meta puts in `entry.id` (Page id for
// Messenger, Instagram account id for Instagram), a send only reaches a
// contact of the account that sends, and a Page connected to one account
// can't be taken over by another.

import type { SupabaseClient } from '@supabase/supabase-js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { encrypt } from '@/lib/whatsapp/encryption'

type Row = Record<string, unknown>
const tables: Record<string, Row[]> = {}

/** Just enough of PostgREST for select/eq/maybeSingle. */
function fakeDb(): SupabaseClient {
  return {
    from(table: string) {
      const filters: [string, unknown][] = []
      const builder = {
        select: () => builder,
        eq: (col: string, val: unknown) => {
          filters.push([col, val])
          return builder
        },
        maybeSingle: async () => {
          const rows = (tables[table] ?? []).filter((r) => filters.every(([c, v]) => r[c] === v))
          if (rows.length > 1) return { data: null, error: { code: 'PGRST116', message: 'multiple rows' } }
          return { data: rows[0] ?? null, error: null }
        },
      }
      return builder
    },
  } as unknown as SupabaseClient
}

vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => fakeDb() }))
const subscribe = vi.fn(async () => {})
vi.mock('@/lib/messenger/api', async (orig) => ({
  ...(await orig<typeof import('@/lib/messenger/api')>()),
  subscribeMessengerPage: (...args: unknown[]) => subscribe(...(args as [])),
}))

const { findMessengerConnectionByPage, loadMessengerConnection } = await import('@/lib/messenger/connection')
const { loadMessengerRecipient } = await import('@/lib/messenger/send')
const { connectMessengerPage } = await import('@/lib/messenger/connect')
const { findInstagramConnectionByIgUser, loadInstagramConnection } = await import('@/lib/instagram/connection')

const messengerRow = (account: string, page: string, token: string): Row => ({
  account_id: account,
  page_id: page,
  page_name: `Page ${page}`,
  page_picture_url: null,
  access_token: encrypt(token),
  fb_user_id: null,
  ai_enabled: true,
  connected_by: null,
})
const instagramRow = (account: string, ig: string, token: string): Row => ({
  account_id: account,
  ig_user_id: ig,
  username: `user${ig}`,
  name: null,
  profile_picture_url: null,
  access_token: encrypt(token),
  token_expires_at: null,
  token_refreshed_at: null,
  ai_enabled: true,
  connected_by: null,
  updated_at: '2026-11-20T00:00:00Z',
})

beforeEach(() => {
  tables.messenger_connections = [messengerRow('acc-A', 'page-A', 'token-A'), messengerRow('acc-B', 'page-B', 'token-B')]
  tables.instagram_connections = [instagramRow('acc-A', 'ig-A', 'ig-token-A'), instagramRow('acc-B', 'ig-B', 'ig-token-B')]
  tables.contacts = [
    { id: 'contact-A', account_id: 'acc-A', messenger_id: 'psid-A' },
    { id: 'contact-B', account_id: 'acc-B', messenger_id: 'psid-B' },
  ]
  subscribe.mockClear()
})

describe('webhook routing', () => {
  it('routes a Messenger entry to the account that owns the Page, with that Page token', async () => {
    const conn = await findMessengerConnectionByPage(fakeDb(), 'page-B')
    expect(conn).toMatchObject({ accountId: 'acc-B', pageId: 'page-B', accessToken: 'token-B' })
  })
  it('drops entries for Pages nobody connected', async () => {
    expect(await findMessengerConnectionByPage(fakeDb(), 'page-X')).toBeNull()
  })
  it('routes an Instagram entry by the Instagram account id', async () => {
    expect(await findInstagramConnectionByIgUser(fakeDb(), 'ig-A')).toMatchObject({ accountId: 'acc-A', accessToken: 'ig-token-A' })
    expect(await findInstagramConnectionByIgUser(fakeDb(), 'ig-X')).toBeNull()
  })
  it('loads only the asking account connection', async () => {
    expect((await loadMessengerConnection(fakeDb(), 'acc-A'))?.pageId).toBe('page-A')
    expect((await loadInstagramConnection(fakeDb(), 'acc-B'))?.igUserId).toBe('ig-B')
    expect(await loadMessengerConnection(fakeDb(), 'acc-C')).toBeNull()
  })
})

describe('sending', () => {
  it('sends from the account own Page to its own contact', async () => {
    const to = await loadMessengerRecipient(fakeDb(), 'acc-A', 'contact-A')
    expect(to).toMatchObject({ psid: 'psid-A', conn: { pageId: 'page-A', accessToken: 'token-A' } })
  })
  it('refuses to message another account contact', async () => {
    await expect(loadMessengerRecipient(fakeDb(), 'acc-A', 'contact-B')).rejects.toMatchObject({ code: 'no_recipient' })
  })
  it('refuses when the account has no Page connected', async () => {
    await expect(loadMessengerRecipient(fakeDb(), 'acc-C', 'contact-A')).rejects.toMatchObject({ code: 'not_connected' })
  })
})

describe('connecting a Page', () => {
  it('refuses a Page already connected to another account, before touching Meta', async () => {
    const result = await connectMessengerPage(fakeDb(), {
      accountId: 'acc-A',
      userId: 'user-A',
      fbUserId: null,
      page: { id: 'page-B', name: 'Page B', pictureUrl: null, accessToken: 'stolen', canMessage: true },
    })
    expect(result).toBe('in_use')
    expect(subscribe).not.toHaveBeenCalled()
  })
  it('refuses a Page where the person cannot message', async () => {
    const result = await connectMessengerPage(fakeDb(), {
      accountId: 'acc-A',
      userId: 'user-A',
      fbUserId: null,
      page: { id: 'page-Z', name: 'Page Z', pictureUrl: null, accessToken: 't', canMessage: false },
    })
    expect(result).toBe('no_messaging')
  })
})
