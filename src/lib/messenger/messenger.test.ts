import { createHmac } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  appSecretProof,
  buildMessengerAuthUrl,
  isMessengerWindowError,
  messengerSendBody,
  signMessengerState,
  verifyMessengerState,
} from './api'
import { describeMessengerEvent, isOwnAppEcho, messengerReferralSource, parseMessengerEntry, type MessengerEvent } from './webhook'
import { openPendingLogin, sealPendingLogin, PENDING_TTL_SECONDS } from './connect'
import { messengerSigningSecrets } from './data-deletion'
import { parseSignedRequest } from '@/lib/instagram/data-deletion'
import { signInstagramState, verifyInstagramState } from '@/lib/instagram/api'
import { verifyMetaWebhookSignature } from '@/lib/whatsapp/webhook-signature'

const PAGE = '1111'
const PSID = '2222'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('OAuth state', () => {
  it('round-trips the account and user', () => {
    const now = 1_800_000_000_000
    const state = signMessengerState('acc-1', 'user-1', now)
    expect(verifyMessengerState(state, now + 60_000)).toEqual({ accountId: 'acc-1', userId: 'user-1' })
  })
  it('rejects tampered, expired and malformed states', () => {
    const now = 1_800_000_000_000
    const state = signMessengerState('acc-1', 'user-1', now)
    const [payload, mac] = state.split('.')
    const forged = Buffer.from(JSON.stringify({ a: 'acc-2', u: 'user-1', t: now })).toString('base64url')
    expect(verifyMessengerState(`${forged}.${mac}`, now)).toBeNull()
    expect(verifyMessengerState(`${payload}.${mac}x`, now)).toBeNull()
    expect(verifyMessengerState(state, now + 16 * 60 * 1000)).toBeNull()
    expect(verifyMessengerState(`${state}.extra`, now)).toBeNull()
    expect(verifyMessengerState(null, now)).toBeNull()
  })
  it('never accepts an Instagram state (and vice versa)', () => {
    vi.stubEnv('INSTAGRAM_APP_SECRET', 'test-meta-app-secret')
    const now = Date.now()
    expect(verifyMessengerState(signInstagramState('acc-1', 'user-1', now), now)).toBeNull()
    expect(verifyInstagramState(signMessengerState('acc-1', 'user-1', now), now)).toBeNull()
  })
  it('fails closed without the app secret', () => {
    const state = signMessengerState('acc-1', 'user-1')
    vi.stubEnv('META_APP_SECRET', '')
    expect(verifyMessengerState(state)).toBeNull()
  })
})

describe('buildMessengerAuthUrl', () => {
  it('uses the Facebook Login for Business configuration when set', () => {
    vi.stubEnv('META_APP_ID', '611267878454401')
    vi.stubEnv('META_FB_LOGIN_CONFIG_ID', '999')
    vi.stubEnv('META_GRAPH_VERSION', 'v27.0')
    const url = new URL(buildMessengerAuthUrl('st'))
    expect(url.origin + url.pathname).toBe('https://www.facebook.com/v27.0/dialog/oauth')
    expect(url.searchParams.get('config_id')).toBe('999')
    expect(url.searchParams.get('scope')).toBeNull()
    expect(url.searchParams.get('client_id')).toBe('611267878454401')
    expect(url.searchParams.get('state')).toBe('st')
    expect(url.searchParams.get('redirect_uri')).toMatch(/\/api\/integrations\/messenger\/callback$/)
  })
  it('falls back to asking the Messenger and Page comment permissions', () => {
    vi.stubEnv('META_FB_LOGIN_CONFIG_ID', '')
    const url = new URL(buildMessengerAuthUrl('st'))
    expect(url.searchParams.get('scope')?.split(',')).toEqual([
      'pages_show_list',
      'pages_messaging',
      'pages_manage_metadata',
      'pages_read_engagement',
      'pages_manage_engagement',
      'business_management',
    ])
  })
})

describe('appSecretProof', () => {
  it('is the HMAC-SHA256 of the token with the app secret', () => {
    expect(appSecretProof('tok', 'secret')).toBe(createHmac('sha256', 'secret').update('tok').digest('hex'))
  })
})

describe('messengerSendBody', () => {
  it('sends automated replies as RESPONSE', () => {
    expect(messengerSendBody(PSID, { kind: 'text', text: 'Hola' })).toEqual({
      messaging_type: 'RESPONSE',
      recipient: { id: PSID },
      message: { text: 'Hola' },
    })
  })
  it('tags a person reply between 24 hours and 7 days as HUMAN_AGENT', () => {
    const body = messengerSendBody(PSID, { kind: 'text', text: 'Hola' }, 'human_agent')
    expect(body.messaging_type).toBe('MESSAGE_TAG')
    expect(body.tag).toBe('HUMAN_AGENT')
  })
  it('caps quick replies to Meta limits', () => {
    const quickReplies = Array.from({ length: 20 }, (_, i) => ({ title: `Opción muy larga número ${i}`, payload: `P${i}` }))
    const body = messengerSendBody(PSID, { kind: 'text', text: 'Elige', quickReplies }) as {
      message: { quick_replies: { title: string; content_type: string }[] }
    }
    expect(body.message.quick_replies).toHaveLength(13)
    expect(body.message.quick_replies.every((q) => q.title.length <= 20 && q.content_type === 'text')).toBe(true)
  })
  it('builds attachments', () => {
    expect(messengerSendBody(PSID, { kind: 'attachment', type: 'image', url: 'https://x/y.jpg' }).message).toEqual({
      attachment: { type: 'image', payload: { url: 'https://x/y.jpg', is_reusable: true } },
    })
  })
})

describe('isMessengerWindowError', () => {
  it('recognizes Meta window errors', () => {
    expect(isMessengerWindowError({ code: 10, subcode: 2018278 })).toBe(true)
    expect(isMessengerWindowError({ message: 'This message is sent outside of allowed window.' })).toBe(true)
    expect(isMessengerWindowError({ code: 190 })).toBe(false)
  })
})

describe('parseMessengerEntry', () => {
  it('reads customer messages, postbacks, referrals and reads', () => {
    const events = parseMessengerEntry({
      id: PAGE,
      messaging: [
        { sender: { id: PSID }, recipient: { id: PAGE }, timestamp: 1, message: { mid: 'm1', text: 'Hola' } },
        { sender: { id: PSID }, recipient: { id: PAGE }, timestamp: 2, postback: { title: 'Precios', payload: 'PRICES' } },
        { sender: { id: PSID }, recipient: { id: PAGE }, timestamp: 3, referral: { ref: 'promo', source: 'SHORTLINK' } },
        { sender: { id: PSID }, recipient: { id: PAGE }, timestamp: 4, read: { watermark: 4 } },
      ],
    })
    expect(events.map((e) => e.kind)).toEqual(['message', 'postback', 'referral', 'read'])
    expect(events[0]).toMatchObject({ psid: PSID, mid: 'm1', text: 'Hola' })
    expect(events[1]).toMatchObject({ payload: 'PRICES', mid: `postback-${PSID}-2` })
  })
  it('turns echoes around (the customer is the recipient) and keeps the app id', () => {
    const [echo] = parseMessengerEntry({
      id: PAGE,
      messaging: [{ sender: { id: PAGE }, recipient: { id: PSID }, timestamp: 5, message: { mid: 'e1', is_echo: true, app_id: 42, text: 'Hi' } }],
    })
    expect(echo).toMatchObject({ kind: 'echo', psid: PSID, appId: '42' })
  })
  it('drops events from the Page to itself and messages without a mid', () => {
    expect(
      parseMessengerEntry({
        id: PAGE,
        messaging: [
          { sender: { id: PAGE }, recipient: { id: PAGE }, message: { mid: 'x', text: 'loop' } },
          { sender: { id: PSID }, recipient: { id: PAGE }, message: { text: 'no mid' } },
        ],
      }),
    ).toEqual([])
  })
})

describe('describeMessengerEvent', () => {
  const base = { kind: 'message' as const, psid: PSID, mid: 'm1', timestamp: Date.UTC(2026, 10, 20), quickReplyPayload: null, replyToMid: null, referral: null }
  const msg = (over: Partial<Extract<MessengerEvent, { kind: 'message' }>>) =>
    ({ ...base, text: null, attachments: [], ...over }) as Extract<MessengerEvent, { kind: 'message' }>

  it('notes stickers, locations and shared links in Spanish', () => {
    const { parts } = describeMessengerEvent(
      msg({
        attachments: [
          { type: 'image', url: 'https://cdn/like.png', title: null, stickerId: 369239263222822, coordinates: null },
          { type: 'location', url: null, title: null, stickerId: null, coordinates: { lat: 18.5, long: -69.9 } },
          { type: 'fallback', url: 'https://x', title: 'Oferta', stickerId: null, coordinates: null },
        ],
      }),
    )
    expect(parts).toHaveLength(1)
    expect(parts[0].contentText).toContain('👍')
    expect(parts[0].contentText).toContain('18.5, -69.9')
    expect(parts[0].contentText).toContain('«Oferta»')
  })
  it('splits several media into rows with the text on the first', () => {
    const { parts } = describeMessengerEvent(
      msg({
        text: 'mira',
        attachments: [
          { type: 'image', url: 'https://cdn/a.jpg', title: null, stickerId: null, coordinates: null },
          { type: 'file', url: 'https://cdn/b.pdf', title: null, stickerId: null, coordinates: null },
        ],
      }),
    )
    expect(parts.map((p) => [p.mid, p.contentType, p.contentText])).toEqual([
      ['m1', 'image', 'mira'],
      ['m1#1', 'document', null],
    ])
  })
  it('keeps quick replies as interactive answers and ads as the source', () => {
    const { parts, source } = describeMessengerEvent(
      msg({ text: 'Sí', quickReplyPayload: 'YES', referral: { source: 'ADS', ad_id: 'ad9', ads_context_data: { ad_title: 'Black Friday' } } }),
    )
    expect(parts[0]).toMatchObject({ contentType: 'interactive', interactiveReplyId: 'YES' })
    expect(parts[0].contentText).toContain('Black Friday')
    expect(source).toMatchObject({ type: 'ad', id: 'ad9', title: 'Black Friday' })
  })
  it('maps m.me links to a link source', () => {
    expect(messengerReferralSource({ ref: 'qr', source: 'SHORTLINK' }, 'now')).toEqual({ type: 'link', ref: 'qr', at: 'now' })
  })
})

describe('isOwnAppEcho', () => {
  it('only matches echoes sent through this app', () => {
    expect(isOwnAppEcho('611267878454401', '611267878454401')).toBe(true)
    expect(isOwnAppEcho('263902037430900', '611267878454401')).toBe(false)
    expect(isOwnAppEcho(null, '611267878454401')).toBe(false)
    expect(isOwnAppEcho('1', undefined)).toBe(false)
  })
})

describe('pending Page choice', () => {
  const who = { accountId: 'acc-1', userId: 'user-1' }
  const sealed = (now: number) => sealPendingLogin({ ...who, fbUserId: 'fb1', userToken: 'EAAG-user' }, now)

  it('opens for the same account and user before it expires', () => {
    const now = 1_800_000_000_000
    expect(openPendingLogin(sealed(now), who, now + 1000)).toMatchObject({ userToken: 'EAAG-user', fbUserId: 'fb1' })
  })
  it('is useless to another account or user, after expiry, or tampered', () => {
    const now = 1_800_000_000_000
    const value = sealed(now)
    expect(openPendingLogin(value, { accountId: 'acc-2', userId: 'user-1' }, now)).toBeNull()
    expect(openPendingLogin(value, { accountId: 'acc-1', userId: 'user-2' }, now)).toBeNull()
    expect(openPendingLogin(value, who, now + PENDING_TTL_SECONDS * 1000 + 1)).toBeNull()
    expect(openPendingLogin(value.slice(0, -2) + '00', who, now)).toBeNull()
    expect(openPendingLogin(undefined, who, now)).toBeNull()
  })
  it('does not carry the token in clear text', () => {
    expect(sealed(Date.now())).not.toContain('EAAG-user')
  })
})

describe('Facebook signed_request (deauthorize / data deletion)', () => {
  const sign = (payload: object, secret: string) => {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
    const sig = createHmac('sha256', secret).update(body).digest('base64url')
    return `${sig}.${body}`
  }
  it('accepts requests signed with the Meta app secret', () => {
    const req = sign({ algorithm: 'HMAC-SHA256', user_id: '1234', issued_at: 1 }, 'test-meta-app-secret')
    expect(parseSignedRequest(req, messengerSigningSecrets())).toEqual({ userId: '1234', issuedAt: 1 })
  })
  it('refuses another secret (the Instagram app cannot sign for Facebook)', () => {
    const req = sign({ algorithm: 'HMAC-SHA256', user_id: '1234' }, 'instagram-app-secret')
    expect(parseSignedRequest(req, messengerSigningSecrets())).toBeNull()
  })
  it('has no secret to verify with when META_APP_SECRET is missing', () => {
    vi.stubEnv('META_APP_SECRET', '')
    expect(messengerSigningSecrets()).toEqual([])
  })
})

describe('Messenger webhook signature', () => {
  const body = JSON.stringify({ object: 'page', entry: [{ id: PAGE, messaging: [] }] })
  const header = (secret: string, raw = body) => `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`

  it('accepts a body signed with the app secret', () => {
    expect(verifyMetaWebhookSignature(body, header('test-meta-app-secret'), 'test-meta-app-secret')).toBe(true)
  })
  it('rejects a modified body, another secret or a missing header', () => {
    expect(verifyMetaWebhookSignature(body.replace(PAGE, '9999'), header('test-meta-app-secret'), 'test-meta-app-secret')).toBe(false)
    expect(verifyMetaWebhookSignature(body, header('other'), 'test-meta-app-secret')).toBe(false)
    expect(verifyMetaWebhookSignature(body, null, 'test-meta-app-secret')).toBe(false)
  })
})
