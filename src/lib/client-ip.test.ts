import { describe, it, expect } from 'vitest'

import { clientIp } from './client-ip'

function req(headers: Record<string, string>): Request {
  return new Request('https://example.test/api/x', { headers })
}

describe('clientIp', () => {
  it('takes the rightmost X-Forwarded-For entry by default (one trusted proxy)', () => {
    // The caller forged "6.6.6.6"; Traefik appended the real address.
    const r = req({ 'x-forwarded-for': '6.6.6.6, 203.0.113.9' })
    expect(clientIp(r, {})).toBe('203.0.113.9')
  })

  it('ignores a forged leftmost entry when there is only one proxy', () => {
    const r = req({ 'x-forwarded-for': '203.0.113.9' })
    expect(clientIp(r, {})).toBe('203.0.113.9')
  })

  it('honours TRUSTED_PROXY_HOPS', () => {
    const r = req({ 'x-forwarded-for': '6.6.6.6, 203.0.113.9, 10.0.0.2' })
    expect(clientIp(r, { TRUSTED_PROXY_HOPS: '2' })).toBe('203.0.113.9')
    expect(clientIp(r, { TRUSTED_PROXY_HOPS: '1' })).toBe('10.0.0.2')
  })

  it('falls back to the leftmost entry when there are fewer entries than hops', () => {
    const r = req({ 'x-forwarded-for': '203.0.113.9' })
    expect(clientIp(r, { TRUSTED_PROXY_HOPS: '3' })).toBe('203.0.113.9')
  })

  it('treats an invalid hop count as the default', () => {
    const r = req({ 'x-forwarded-for': '6.6.6.6, 203.0.113.9' })
    expect(clientIp(r, { TRUSTED_PROXY_HOPS: 'abc' })).toBe('203.0.113.9')
    expect(clientIp(r, { TRUSTED_PROXY_HOPS: '-1' })).toBe('203.0.113.9')
  })

  it('ignores X-Forwarded-For with zero trusted hops', () => {
    const r = req({ 'x-forwarded-for': '6.6.6.6', 'x-real-ip': '198.51.100.7' })
    expect(clientIp(r, { TRUSTED_PROXY_HOPS: '0' })).toBe('198.51.100.7')
  })

  it('uses cf-connecting-ip only when TRUST_CLOUDFLARE is on', () => {
    const r = req({
      'cf-connecting-ip': '198.51.100.7',
      'x-forwarded-for': '6.6.6.6, 172.68.1.1',
    })
    expect(clientIp(r, { TRUST_CLOUDFLARE: 'true' })).toBe('198.51.100.7')
    expect(clientIp(r, {})).toBe('172.68.1.1')
  })

  it('falls back to X-Forwarded-For when Cloudflare is trusted but the header is missing', () => {
    const r = req({ 'x-forwarded-for': '6.6.6.6, 203.0.113.9' })
    expect(clientIp(r, { TRUST_CLOUDFLARE: 'true' })).toBe('203.0.113.9')
  })

  it('falls back to x-real-ip, then unknown', () => {
    expect(clientIp(req({ 'x-real-ip': ' 198.51.100.7 ' }), {})).toBe('198.51.100.7')
    expect(clientIp(req({}), {})).toBe('unknown')
    expect(clientIp(req({ 'x-forwarded-for': ' , ' }), {})).toBe('unknown')
  })

  it('strips ports and IPv6 brackets', () => {
    expect(clientIp(req({ 'x-forwarded-for': '203.0.113.9:4567' }), {})).toBe('203.0.113.9')
    expect(clientIp(req({ 'x-forwarded-for': '[2001:db8::1]:443' }), {})).toBe('2001:db8::1')
    expect(clientIp(req({ 'x-forwarded-for': '2001:db8::1' }), {})).toBe('2001:db8::1')
  })
})
