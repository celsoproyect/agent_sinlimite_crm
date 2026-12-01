import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const exchange = vi.fn()
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { exchangeCodeForSession: exchange } }),
}))

import { GET } from './route'

// Behind Dokploy's proxy the request reaches Next as the container's address.
const internal = (path: string, headers: Record<string, string> = {}) =>
  new Request(`https://0.0.0.0:3000${path}`, { headers })

describe('GET /auth/callback', () => {
  const saved = { app: process.env.NEXT_PUBLIC_APP_URL, site: process.env.NEXT_PUBLIC_SITE_URL }
  beforeEach(() => {
    exchange.mockReset()
    delete process.env.NEXT_PUBLIC_APP_URL
    delete process.env.NEXT_PUBLIC_SITE_URL
  })
  afterEach(() => {
    process.env.NEXT_PUBLIC_APP_URL = saved.app
    process.env.NEXT_PUBLIC_SITE_URL = saved.site
    if (saved.app === undefined) delete process.env.NEXT_PUBLIC_APP_URL
    if (saved.site === undefined) delete process.env.NEXT_PUBLIC_SITE_URL
  })

  it('sends a confirmed signup to the public onboarding URL, not 0.0.0.0', async () => {
    process.env.NEXT_PUBLIC_SITE_URL = 'https://app.example.com/'
    exchange.mockResolvedValue({ error: null })
    const res = await GET(internal('/auth/callback?code=abc&next=/onboarding&from=signup'))
    expect(res.headers.get('location')).toBe('https://app.example.com/onboarding')
  })

  it('falls back to the forwarded host when no URL is configured', async () => {
    exchange.mockResolvedValue({ error: { message: 'no verifier' } })
    const res = await GET(
      internal('/auth/callback?code=abc&from=signup', { 'x-forwarded-host': 'app.example.com', 'x-forwarded-proto': 'https' }),
    )
    expect(res.headers.get('location')).toBe('https://app.example.com/login?confirmed=1')
  })

  it('never forwards to another site', async () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.com'
    exchange.mockResolvedValue({ error: null })
    const res = await GET(internal('/auth/callback?code=abc&next=//evil.com'))
    expect(res.headers.get('location')).toBe('https://app.example.com/dashboard')
  })
  it('a recovery code that fails here goes to /reset-password with the reason', async () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.com'
    exchange.mockResolvedValue({ error: { message: 'invalid flow state', code: 'bad_code_verifier' } })
    const res = await GET(internal('/auth/callback?code=abc&next=/reset-password'))
    expect(res.headers.get('location')).toBe('https://app.example.com/reset-password?error=link')
  })

  it('an expired recovery link says so', async () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.com'
    const res = await GET(internal('/auth/callback?next=/reset-password&error=access_denied&error_code=otp_expired'))
    expect(res.headers.get('location')).toBe('https://app.example.com/reset-password?error=expired')
    expect(exchange).not.toHaveBeenCalled()
  })

  it('an implicit-flow recovery (no code) goes on to /reset-password, where the fragment is read', async () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.com'
    const res = await GET(internal('/auth/callback?next=/reset-password'))
    expect(res.headers.get('location')).toBe('https://app.example.com/reset-password')
  })

  it('a recovery code that works lands on /reset-password', async () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.com'
    exchange.mockResolvedValue({ error: null })
    const res = await GET(internal('/auth/callback?code=abc&next=/reset-password'))
    expect(res.headers.get('location')).toBe('https://app.example.com/reset-password')
  })

  it('other failed links still go to /login with the error', async () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.com'
    exchange.mockResolvedValue({ error: { message: 'x' } })
    const res = await GET(internal('/auth/callback?code=abc&next=/dashboard'))
    expect(res.headers.get('location')).toBe('https://app.example.com/login?error=auth_callback_failed')
  })
})
