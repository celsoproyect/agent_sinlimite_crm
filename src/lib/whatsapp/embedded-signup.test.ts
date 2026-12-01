import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/whatsapp/encryption', () => ({
  encrypt: (v: string) => `enc:${v}`,
  decrypt: (v: string) => v.replace(/^enc:/, ''),
}))

import { createFakeDb } from '@/lib/comments/fake-db'
import {
  coexistenceEnabled,
  completeEmbeddedSignup,
  embeddedSignupClientConfig,
  isFacebookOrigin,
  logSignupSession,
  parseSignupMessage,
  requestCoexistenceSyncs,
} from './embedded-signup'

const ENV = {
  META_APP_ID: '611267878454401',
  META_APP_SECRET: 'test-secret',
  META_WA_ES_CONFIG_ID: '999000111',
  META_GRAPH_VERSION: 'v27.0',
}

const WABA = '1540542357291038'
const PHONE = '1206934512513251'

type Call = { url: string; method: string; body: unknown; auth: string | null }

function mockGraph(overrides: Record<string, (call: Call) => { status?: number; body: unknown }> = {}) {
  const calls: Call[] = []
  const fetchMock = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input)
    const headers = (init.headers ?? {}) as Record<string, string>
    const call: Call = {
      url,
      method: init.method ?? 'GET',
      body: init.body ? JSON.parse(String(init.body)) : null,
      auth: headers.Authorization ?? null,
    }
    calls.push(call)
    const path = new URL(url).pathname.replace(/^\/v[\d.]+/, '')
    const key = `${call.method} ${path}`
    const handler = overrides[key]
    let res: { status?: number; body: unknown }
    if (handler) res = handler(call)
    else if (key === 'GET /oauth/access_token') res = { body: { access_token: 'BIZ_TOKEN' } }
    else if (key === `GET /${WABA}/phone_numbers`)
      res = {
        body: { data: [{ id: PHONE, display_phone_number: '+1 809 555 0101', verified_name: 'Demo', is_on_biz_app: false }] },
      }
    else if (key === `POST /${WABA}/subscribed_apps`) res = { body: { success: true } }
    else if (key === `POST /${PHONE}/register`) res = { body: { success: true } }
    else if (key === `POST /${PHONE}/smb_app_data`) res = { body: { success: true } }
    else res = { status: 404, body: { error: { message: `unexpected ${key}`, code: 100 } } }
    return new Response(JSON.stringify(res.body), { status: res.status ?? 200 })
  })
  vi.stubGlobal('fetch', fetchMock)
  return calls
}

const input = (over: Partial<Parameters<typeof completeEmbeddedSignup>[1]> = {}) => ({
  accountId: 'acc-1',
  userId: 'user-1',
  code: 'CODE123',
  wabaId: WABA,
  phoneNumberId: PHONE,
  businessId: '777',
  coexistence: false,
  pin: '123456',
  ...over,
})

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('session events', () => {
  it('only trusts https facebook.com origins', () => {
    expect(isFacebookOrigin('https://www.facebook.com')).toBe(true)
    expect(isFacebookOrigin('https://web.facebook.com')).toBe(true)
    expect(isFacebookOrigin('http://www.facebook.com')).toBe(false)
    expect(isFacebookOrigin('https://facebook.com.evil.test')).toBe(false)
    expect(isFacebookOrigin('https://evilfacebook.com')).toBe(false)
  })

  it('parses FINISH, Coexistence, CANCEL and ERROR', () => {
    const o = 'https://www.facebook.com'
    expect(
      parseSignupMessage(
        o,
        JSON.stringify({ type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH', data: { phone_number_id: PHONE, waba_id: WABA, business_id: '7' } }),
      ),
    ).toEqual({ kind: 'finish', wabaId: WABA, phoneNumberId: PHONE, businessId: '7', coexistence: false })
    expect(
      parseSignupMessage(o, { type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING', data: { waba_id: WABA } }),
    ).toMatchObject({ kind: 'finish_coexistence', wabaId: WABA, coexistence: true })
    expect(
      parseSignupMessage(o, { type: 'WA_EMBEDDED_SIGNUP', event: 'CANCEL', data: { current_step: 'PHONE_NUMBER_SETUP' } }),
    ).toEqual({ kind: 'cancel', currentStep: 'PHONE_NUMBER_SETUP' })
    expect(
      parseSignupMessage(o, {
        type: 'WA_EMBEDDED_SIGNUP',
        event: 'CANCEL',
        data: { error_message: 'boom', error_id: '524126', session_id: 's1' },
      }),
    ).toMatchObject({ kind: 'error', errorMessage: 'boom' })
  })

  it('ignores other origins, other message types and garbage', () => {
    const msg = { type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH', data: { waba_id: WABA } }
    expect(parseSignupMessage('https://example.com', msg)).toBeNull()
    expect(parseSignupMessage('https://www.facebook.com', { type: 'OTHER' })).toBeNull()
    expect(parseSignupMessage('https://www.facebook.com', 'not json')).toBeNull()
    expect(parseSignupMessage('https://www.facebook.com', { type: 'WA_EMBEDDED_SIGNUP', event: 'FINISH', data: {} })).toBeNull()
  })

  it('logs a session row, and tolerates the table missing before 087', async () => {
    const fake = createFakeDb()
    expect(await logSignupSession(fake.db, { accountId: 'acc-1', userId: 'u', event: 'cancel', currentStep: 'X' })).toBe(true)
    expect(fake.tables.whatsapp_signup_sessions[0]).toMatchObject({ account_id: 'acc-1', event: 'cancel', current_step: 'X' })

    const broken = {
      from: () => ({ insert: async () => ({ error: { code: '42P01', message: 'missing' } }) }),
    } as unknown as Parameters<typeof logSignupSession>[0]
    expect(await logSignupSession(broken, { accountId: 'a', userId: null, event: 'error' })).toBe(false)
  })
})

describe('client config', () => {
  it('needs the app id, the ES config id and the app secret', () => {
    expect(embeddedSignupClientConfig(ENV)).toMatchObject({ configured: true, configId: '999000111', graphVersion: 'v27.0' })
    expect(embeddedSignupClientConfig({ ...ENV, META_WA_ES_CONFIG_ID: '' }).configured).toBe(false)
    expect(embeddedSignupClientConfig({ ...ENV, META_APP_SECRET: '' }).configured).toBe(false)
    // Never exposes the secret.
    expect(JSON.stringify(embeddedSignupClientConfig(ENV))).not.toContain('test-secret')
  })

  it('Coexistence is off unless WHATSAPP_COEXISTENCE_ENABLED is true', () => {
    expect(coexistenceEnabled({})).toBe(false)
    expect(coexistenceEnabled({ WHATSAPP_COEXISTENCE_ENABLED: 'false' })).toBe(false)
    expect(coexistenceEnabled({ WHATSAPP_COEXISTENCE_ENABLED: ' true ' })).toBe(true)
    expect(coexistenceEnabled({ WHATSAPP_COEXISTENCE_ENABLED: '1' })).toBe(true)
    expect(embeddedSignupClientConfig(ENV).coexistenceEnabled).toBe(false)
    expect(embeddedSignupClientConfig({ ...ENV, WHATSAPP_COEXISTENCE_ENABLED: 'true' }).coexistenceEnabled).toBe(true)
  })
})

describe('completeEmbeddedSignup', () => {
  it('exchanges the code server side, subscribes the WABA, registers the new number and stores the token encrypted', async () => {
    const calls = mockGraph()
    const fake = createFakeDb()
    const res = await completeEmbeddedSignup(fake.db, input(), ENV)
    expect(res).toMatchObject({ ok: true, phoneNumberId: PHONE, wabaId: WABA, displayPhoneNumber: '+1 809 555 0101' })

    const exchange = new URL(calls[0].url)
    expect(exchange.pathname).toBe('/v27.0/oauth/access_token')
    expect(exchange.searchParams.get('client_id')).toBe(ENV.META_APP_ID)
    expect(exchange.searchParams.get('client_secret')).toBe(ENV.META_APP_SECRET)
    expect(exchange.searchParams.get('code')).toBe('CODE123')

    const subscribe = calls.find((c) => c.url.endsWith(`/${WABA}/subscribed_apps`))
    expect(subscribe).toMatchObject({ method: 'POST', auth: 'Bearer BIZ_TOKEN' })
    const register = calls.find((c) => c.url.endsWith(`/${PHONE}/register`))
    expect(register?.body).toEqual({ messaging_product: 'whatsapp', pin: '123456' })

    const row = fake.tables.whatsapp_config[0]
    expect(row).toMatchObject({
      account_id: 'acc-1',
      phone_number_id: PHONE,
      waba_id: WABA,
      access_token: 'enc:BIZ_TOKEN',
      status: 'connected',
      connection_mode: 'embedded',
      is_coexistence: false,
      business_id: '777',
    })
  })

  it('never registers a Coexistence number and picks the one on the app', async () => {
    const calls = mockGraph({
      [`GET /${WABA}/phone_numbers`]: () => ({
        body: {
          data: [
            { id: '111112', display_phone_number: '+1 809 000', is_on_biz_app: false },
            { id: PHONE, display_phone_number: '+1 809 555 0101', is_on_biz_app: true },
          ],
        },
      }),
    })
    const fake = createFakeDb()
    const res = await completeEmbeddedSignup(
      fake.db,
      input({ coexistence: true, phoneNumberId: null, pin: null }),
      { ...ENV, WHATSAPP_COEXISTENCE_ENABLED: 'true' },
    )
    expect(res).toMatchObject({ ok: true, phoneNumberId: PHONE, coexistence: true })
    expect(calls.some((c) => c.url.includes('/register'))).toBe(false)
    expect(calls.some((c) => c.url.endsWith('/subscribed_apps'))).toBe(true)
    expect(fake.tables.whatsapp_config[0]).toMatchObject({ is_coexistence: true, status: 'connected' })
  })

  it('refuses Coexistence while WHATSAPP_COEXISTENCE_ENABLED is off, before touching Meta', async () => {
    const calls = mockGraph()
    const fake = createFakeDb()
    const res = await completeEmbeddedSignup(fake.db, input({ coexistence: true, pin: null }), ENV)
    expect(res).toMatchObject({ ok: false, error: 'coexistence_disabled', status: 403 })
    expect(calls).toHaveLength(0)
    expect(fake.tables.whatsapp_config ?? []).toHaveLength(0)
  })

  it("passes Meta's error code along (200 = permissions)", async () => {
    mockGraph({
      [`POST /${WABA}/subscribed_apps`]: () => ({ status: 403, body: { error: { message: '(#200) Permissions error', code: 200 } } }),
    })
    const res = await completeEmbeddedSignup(createFakeDb().db, input(), ENV)
    expect(res).toMatchObject({ ok: false, error: 'subscribe_failed', metaCode: 200 })
  })

  it('asks for the PIN before touching Meta on a new number', async () => {
    const calls = mockGraph()
    const res = await completeEmbeddedSignup(createFakeDb().db, input({ pin: '12' }), ENV)
    expect(res).toMatchObject({ ok: false, error: 'pin_required', status: 400 })
    expect(calls).toHaveLength(0)
  })

  it('refuses when the server is not configured', async () => {
    mockGraph()
    const res = await completeEmbeddedSignup(createFakeDb().db, input(), { ...ENV, META_WA_ES_CONFIG_ID: '' })
    expect(res).toMatchObject({ ok: false, error: 'not_configured' })
  })

  it('reports a failed code exchange', async () => {
    mockGraph({ 'GET /oauth/access_token': () => ({ status: 400, body: { error: { message: 'Code expired', code: 100 } } }) })
    const res = await completeEmbeddedSignup(createFakeDb().db, input(), ENV)
    expect(res).toMatchObject({ ok: false, error: 'exchange_failed', message: 'Code expired' })
  })

  it('keeps tenants apart: a number held by another account is refused and that row is untouched', async () => {
    const calls = mockGraph()
    const fake = createFakeDb({
      whatsapp_config: [{ id: 'cfg-b', account_id: 'acc-2', phone_number_id: PHONE, status: 'connected', access_token: 'enc:B' }],
    })
    const res = await completeEmbeddedSignup(fake.db, input(), ENV)
    expect(res).toMatchObject({ ok: false, error: 'phone_taken', status: 409 })
    expect(calls.some((c) => c.url.endsWith('/subscribed_apps'))).toBe(false)
    expect(fake.tables.whatsapp_config).toHaveLength(1)
    expect(fake.tables.whatsapp_config[0]).toMatchObject({ account_id: 'acc-2', access_token: 'enc:B' })
  })

  it('refuses a second number on an account that already has one connected', async () => {
    mockGraph()
    const fake = createFakeDb({
      whatsapp_config: [{ id: 'cfg-a', account_id: 'acc-1', phone_number_id: '5550001', status: 'connected' }],
    })
    const res = await completeEmbeddedSignup(fake.db, input(), ENV)
    expect(res).toMatchObject({ ok: false, error: 'other_number_connected' })
  })

  it('reconnects the same number on the existing row', async () => {
    mockGraph()
    const fake = createFakeDb({
      whatsapp_config: [{ id: 'cfg-a', account_id: 'acc-1', phone_number_id: PHONE, status: 'disconnected', access_token: 'enc:OLD' }],
    })
    const res = await completeEmbeddedSignup(fake.db, input(), ENV)
    expect(res.ok).toBe(true)
    expect(fake.tables.whatsapp_config).toHaveLength(1)
    expect(fake.tables.whatsapp_config[0]).toMatchObject({ id: 'cfg-a', access_token: 'enc:BIZ_TOKEN', status: 'connected' })
  })

  it('saves without the 087 columns before the migration', async () => {
    mockGraph()
    const fake = createFakeDb()
    fake.missingColumns.whatsapp_config = ['connection_mode']
    const res = await completeEmbeddedSignup(fake.db, input(), ENV)
    expect(res.ok).toBe(true)
    const row = fake.tables.whatsapp_config[0]
    expect(row.access_token).toBe('enc:BIZ_TOKEN')
    expect(row).not.toHaveProperty('connection_mode')
  })

  it('stores a failed registration as disconnected', async () => {
    mockGraph({ [`POST /${PHONE}/register`]: () => ({ status: 400, body: { error: { message: 'Wrong PIN', code: 133005 } } }) })
    const fake = createFakeDb()
    const res = await completeEmbeddedSignup(fake.db, input(), ENV)
    expect(res).toMatchObject({ ok: false, error: 'register_failed' })
    expect(fake.tables.whatsapp_config[0]).toMatchObject({ status: 'disconnected', last_registration_error: 'Wrong PIN' })
  })

  it('reports a failed WABA subscription without saving', async () => {
    mockGraph({ [`POST /${WABA}/subscribed_apps`]: () => ({ status: 403, body: { error: { message: 'No permission', code: 200 } } }) })
    const fake = createFakeDb()
    const res = await completeEmbeddedSignup(fake.db, input(), ENV)
    expect(res).toMatchObject({ ok: false, error: 'subscribe_failed' })
    expect(fake.tables.whatsapp_config ?? []).toHaveLength(0)
  })
})

describe('requestCoexistenceSyncs', () => {
  it('asks for contacts then history once, and stamps both', async () => {
    const calls = mockGraph()
    const fake = createFakeDb({ whatsapp_config: [{ id: 'cfg-a', account_id: 'acc-1', phone_number_id: PHONE }] })
    const first = await requestCoexistenceSyncs(fake.db, { accountId: 'acc-1', phoneNumberId: PHONE, token: 'T' }, ENV)
    expect(first).toEqual({ contacts: true, history: true })
    const syncs = calls.filter((c) => c.url.endsWith('/smb_app_data')).map((c) => (c.body as { sync_type: string }).sync_type)
    expect(syncs).toEqual(['smb_app_state_sync', 'history'])
    expect(fake.tables.whatsapp_config[0]).toMatchObject({ history_sync_status: 'importing' })

    const again = await requestCoexistenceSyncs(fake.db, { accountId: 'acc-1', phoneNumberId: PHONE, token: 'T' }, ENV)
    expect(again).toEqual({ contacts: false, history: false })
    expect(calls.filter((c) => c.url.endsWith('/smb_app_data'))).toHaveLength(2)
  })
})
