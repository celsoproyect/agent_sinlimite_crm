// Meta's webhooks and Facebook/Instagram Login callbacks must always
// exist and answer on their own terms (hub.challenge, signed_request,
// signature), whatever modules any business has on. The `messenger` /
// `instagram` modules only gate the UI routes and per-account processing.
// If one of these files is missing from the build, production answers
// 404 and Meta refuses to save the app settings.

import { createHmac } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Every module switched off for every account.
const moduleCheck = vi.fn(async () => false)
vi.mock('@/lib/modules-server', () => ({ accountModuleEnabled: (...a: unknown[]) => moduleCheck(...(a as [])) }))
vi.mock('@/lib/automations/admin-client', () => ({ supabaseAdmin: () => ({}) }))
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: () => ({}) }))
vi.mock('next/server', async (orig) => ({ ...(await orig<typeof import('next/server')>()), after: () => {} }))
const processMessenger = vi.fn(async () => {})
vi.mock('@/lib/messenger/inbound', () => ({ processMessengerWebhook: (...a: unknown[]) => processMessenger(...(a as [])) }))
const fileFb = vi.fn(async () => ({ code: 'FBD-ABCDEF1234', accounts: [] as string[] }))
vi.mock('@/lib/messenger/data-deletion', async (orig) => ({
  ...(await orig<typeof import('@/lib/messenger/data-deletion')>()),
  fileMessengerDeletionForFacebookUser: (...a: unknown[]) => fileFb(...(a as [])),
}))

const ROUTES: Array<{ path: string; file: string; methods: Array<'GET' | 'POST'> }> = [
  { path: '/api/messenger/webhook', file: 'src/app/api/messenger/webhook/route.ts', methods: ['GET', 'POST'] },
  { path: '/api/integrations/messenger/callback', file: 'src/app/api/integrations/messenger/callback/route.ts', methods: ['GET'] },
  { path: '/api/facebook/deauthorize', file: 'src/app/api/facebook/deauthorize/route.ts', methods: ['POST'] },
  { path: '/api/facebook/data-deletion', file: 'src/app/api/facebook/data-deletion/route.ts', methods: ['POST'] },
  { path: '/api/instagram/webhook', file: 'src/app/api/instagram/webhook/route.ts', methods: ['GET', 'POST'] },
  { path: '/api/integrations/instagram/callback', file: 'src/app/api/integrations/instagram/callback/route.ts', methods: ['GET'] },
  { path: '/api/instagram/deauthorize', file: 'src/app/api/instagram/deauthorize/route.ts', methods: ['POST'] },
  { path: '/api/instagram/data-deletion', file: 'src/app/api/instagram/data-deletion/route.ts', methods: ['POST'] },
  { path: '/data-deletion', file: 'src/app/data-deletion/route.ts', methods: ['GET'] },
]

const load = (file: string) => import(/* @vite-ignore */ `@/${file.replace(/^src\//, '').replace(/\.ts$/, '')}`)

function signedRequest(userId: string, secret: string): string {
  const body = Buffer.from(JSON.stringify({ algorithm: 'HMAC-SHA256', user_id: userId })).toString('base64url')
  return `${createHmac('sha256', secret).update(body).digest('base64url')}.${body}`
}
const form = (signed: string) => {
  const f = new FormData()
  f.set('signed_request', signed)
  return f
}

beforeEach(() => {
  vi.stubEnv('META_WEBHOOK_VERIFY_TOKEN', 'verify-me')
  vi.stubEnv('META_APP_SECRET', 'test-meta-app-secret')
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  moduleCheck.mockClear()
  fileFb.mockClear()
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('Meta public routes exist in the app', () => {
  it.each(ROUTES)('$path → $file exports $methods', async ({ file, methods }) => {
    expect(existsSync(join(process.cwd(), file)), `${file} is missing`).toBe(true)
    const mod = await load(file)
    for (const m of methods) expect(typeof mod[m], `${file} has no ${m}`).toBe('function')
  })
})

describe('they answer with every module off', () => {
  it('Messenger webhook echoes hub.challenge', async () => {
    const { GET } = await import('./messenger/webhook/route')
    const res = await GET(
      new Request('https://app.example.com/api/messenger/webhook?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=12345'),
    )
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('12345')
    expect(moduleCheck).not.toHaveBeenCalled()
  })

  it('Messenger webhook refuses a wrong verify token with 403, not 404', async () => {
    const { GET } = await import('./messenger/webhook/route')
    const res = await GET(new Request('https://app.example.com/api/messenger/webhook?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=1'))
    expect(res.status).toBe(403)
  })

  it('Messenger webhook acks a signed POST (per-account module checks happen later, in processing)', async () => {
    const { POST } = await import('./messenger/webhook/route')
    const raw = JSON.stringify({ object: 'page', entry: [] })
    const sig = `sha256=${createHmac('sha256', 'test-meta-app-secret').update(raw).digest('hex')}`
    const res = await POST(new Request('https://app.example.com/api/messenger/webhook', { method: 'POST', body: raw, headers: { 'x-hub-signature-256': sig } }))
    expect(res.status).toBe(200)
    const bad = await POST(new Request('https://app.example.com/api/messenger/webhook', { method: 'POST', body: raw, headers: { 'x-hub-signature-256': 'sha256=00' } }))
    expect(bad.status).toBe(401)
  })

  it('Facebook Login callback redirects back to Canales without a state', async () => {
    const { GET } = await import('./integrations/messenger/callback/route')
    const res = await GET(new Request('https://app.example.com/api/integrations/messenger/callback'))
    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toContain('/channels?messenger=error')
  })

  it.each([
    ['deauthorize', () => import('./facebook/deauthorize/route')],
    ['data-deletion', () => import('./facebook/data-deletion/route')],
  ] as const)('Facebook %s validates signed_request (400) and accepts a valid one', async (_n, mod) => {
    const { POST } = await mod()
    const url = 'https://app.example.com/api/facebook/x'
    expect((await POST(new Request(url, { method: 'POST', body: form('bad.sig') }))).status).toBe(400)
    const ok = await POST(new Request(url, { method: 'POST', body: form(signedRequest('1234567890', 'test-meta-app-secret')) }))
    expect(ok.status).toBe(200)
    expect(fileFb).toHaveBeenCalled()
    expect(moduleCheck).not.toHaveBeenCalled()
  })
})
