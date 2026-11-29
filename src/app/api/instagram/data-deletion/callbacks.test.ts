// Meta's Instagram API with Instagram Login callbacks: deauthorize
// (/api/instagram/deauthorize), data deletion (/api/instagram/data-deletion)
// and the public status page (/data-deletion?code=IGD-…). The signed_request
// must be signed with INSTAGRAM_APP_SECRET; the Meta app secret is refused.

import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const db = { tag: 'admin-db' }
vi.mock('@/lib/automations/admin-client', () => ({ supabaseAdmin: () => db }))

const afterTasks: Array<() => unknown> = []
vi.mock('next/server', async (orig) => ({
  ...(await orig<typeof import('next/server')>()),
  after: (task: () => unknown) => {
    afterTasks.push(task)
  },
}))

const fileDeletion = vi.fn()
const purgeDue = vi.fn(async () => 1)
const loadStatus = vi.fn()
vi.mock('@/lib/instagram/data-deletion', async (orig) => ({
  ...(await orig<typeof import('@/lib/instagram/data-deletion')>()),
  fileDeletionForMetaUser: (...args: unknown[]) => fileDeletion(...args),
  purgeDueInstagramDeletions: (...args: unknown[]) => purgeDue(...(args as [])),
  loadDeletionStatus: (...args: unknown[]) => loadStatus(...args),
}))

const { POST: deauthorize } = await import('../deauthorize/route')
const { POST: dataDeletion } = await import('./route')
const { GET: statusPage } = await import('@/app/data-deletion/route')

const IG_SECRET = 'test-instagram-app-secret'
const IG_USER = '17841400000000001'

function signed(payload: object, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const sig = createHmac('sha256', secret).update(body).digest('base64url')
  return `${sig}.${body}`
}

function callback(path: string, signedRequest?: string): Request {
  const form = new FormData()
  if (signedRequest !== undefined) form.set('signed_request', signedRequest)
  return new Request(`https://app.example.com${path}`, { method: 'POST', body: form })
}

const good = () => signed({ algorithm: 'HMAC-SHA256', issued_at: 1764400000, user_id: IG_USER }, IG_SECRET)

beforeEach(() => {
  vi.stubEnv('INSTAGRAM_APP_SECRET', IG_SECRET)
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.crm.agentesinlimite.com/')
  fileDeletion.mockReset()
  purgeDue.mockClear()
  loadStatus.mockReset()
  afterTasks.length = 0
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe.each([
  ['deauthorize', '/api/instagram/deauthorize', deauthorize],
  ['data deletion', '/api/instagram/data-deletion', dataDeletion],
] as const)('%s signature', (_name, path, handler) => {
  it('rejects a missing or malformed signed_request', async () => {
    expect((await handler(callback(path))).status).toBe(400)
    expect((await handler(callback(path, 'not-a-signed-request'))).status).toBe(400)
    expect(fileDeletion).not.toHaveBeenCalled()
  })
  it('rejects a request signed with the Meta (Facebook) app secret', async () => {
    const fb = signed({ algorithm: 'HMAC-SHA256', user_id: IG_USER }, process.env.META_APP_SECRET || 'test-meta-app-secret')
    expect((await handler(callback(path, fb))).status).toBe(400)
    expect(fileDeletion).not.toHaveBeenCalled()
  })
  it('rejects everything when INSTAGRAM_APP_SECRET is not set', async () => {
    vi.stubEnv('INSTAGRAM_APP_SECRET', '')
    expect((await handler(callback(path, good()))).status).toBe(400)
    expect(fileDeletion).not.toHaveBeenCalled()
  })
  it('rejects a tampered payload', async () => {
    const [sig] = good().split('.')
    const other = Buffer.from(JSON.stringify({ algorithm: 'HMAC-SHA256', user_id: '999' })).toString('base64url')
    expect((await handler(callback(path, `${sig}.${other}`))).status).toBe(400)
  })
})

describe('POST /api/instagram/deauthorize', () => {
  it('deletes the token and schedules the 30-day purge for that Instagram user', async () => {
    fileDeletion.mockResolvedValue({ code: 'IGD-ABCDEF1234', accountId: 'acc-A' })
    const res = await deauthorize(callback('/api/instagram/deauthorize', good()))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(fileDeletion).toHaveBeenCalledWith(db, IG_USER, 'deauthorized')
  })
  it('answers 200 for a user that has no connection', async () => {
    fileDeletion.mockResolvedValue({ code: 'IGD-ABCDEF1234', accountId: null })
    expect((await deauthorize(callback('/api/instagram/deauthorize', good()))).status).toBe(200)
  })
  it('answers 500 when filing fails, so Meta retries', async () => {
    fileDeletion.mockRejectedValue(new Error('db down'))
    expect((await deauthorize(callback('/api/instagram/deauthorize', good()))).status).toBe(500)
  })
})

describe('POST /api/instagram/data-deletion', () => {
  it('answers { url, confirmation_code } with an IGD- code and purges right after', async () => {
    fileDeletion.mockResolvedValue({ code: 'IGD-7F3K9QX2M4', accountId: 'acc-A' })
    const res = await dataDeletion(callback('/api/instagram/data-deletion', good()))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      url: 'https://app.crm.agentesinlimite.com/data-deletion?code=IGD-7F3K9QX2M4',
      confirmation_code: 'IGD-7F3K9QX2M4',
    })
    expect(fileDeletion).toHaveBeenCalledWith(db, IG_USER, 'deletion_request')
    expect(afterTasks).toHaveLength(1)
    await afterTasks[0]()
    expect(purgeDue).toHaveBeenCalledWith(db)
  })
  it('still gives Meta an IGD- code when the deletion could not be tracked (before migration 084)', async () => {
    fileDeletion.mockResolvedValue({ code: null, accountId: null })
    const body = await (await dataDeletion(callback('/api/instagram/data-deletion', good()))).json()
    expect(body.confirmation_code).toMatch(/^IGD-[A-Z0-9]{6,20}$/)
    expect(body.url).toBe(`https://app.crm.agentesinlimite.com/data-deletion?code=${body.confirmation_code}`)
  })
  it('falls back to the request origin when no public URL is configured', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', '')
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', '')
    fileDeletion.mockResolvedValue({ code: 'IGD-AAAAAA', accountId: 'acc-A' })
    const body = await (await dataDeletion(callback('/api/instagram/data-deletion', good()))).json()
    expect(body.url).toBe('https://app.example.com/data-deletion?code=IGD-AAAAAA')
  })
  it('answers 500 when filing fails', async () => {
    fileDeletion.mockRejectedValue(new Error('db down'))
    expect((await dataDeletion(callback('/api/instagram/data-deletion', good()))).status).toBe(500)
    expect(afterTasks).toHaveLength(0)
  })
})

describe('GET /data-deletion (status page)', () => {
  const page = (code?: string) =>
    statusPage(new Request(`https://app.example.com/data-deletion${code === undefined ? '' : `?code=${encodeURIComponent(code)}`}`))

  it('looks up an IGD- code (case-insensitive) and shows its status, not indexed or cached', async () => {
    loadStatus.mockResolvedValue({
      confirmationCode: 'IGD-7F3K9QX2M4',
      platform: 'instagram',
      status: 'completed',
      reason: 'deletion_request',
      createdAt: '2026-11-29T12:00:00Z',
      purgeAfter: '2026-11-29T12:00:00Z',
      completedAt: '2026-11-29T12:00:05Z',
    })
    const res = await page('igd-7f3k9qx2m4')
    expect(loadStatus).toHaveBeenCalledWith(db, 'IGD-7F3K9QX2M4')
    expect(res.headers.get('content-type')).toContain('text/html')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('x-robots-tag')).toBe('noindex')
    expect(await res.text()).toContain('IGD-7F3K9QX2M4')
  })
  it('never queries the database for a malformed code', async () => {
    const res = await page("IGD-<script>alert(1)</script>")
    expect(loadStatus).not.toHaveBeenCalled()
    expect(await res.text()).not.toContain('<script>alert')
  })
  it('renders without a code', async () => {
    expect((await page()).status).toBe(200)
    expect(loadStatus).not.toHaveBeenCalled()
  })
})
