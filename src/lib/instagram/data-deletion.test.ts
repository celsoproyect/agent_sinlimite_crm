import { createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  deletionStatusHtml,
  newConfirmationCode,
  parseSignedRequest,
  storagePathFromPublicUrl,
} from './data-deletion'

function signed(payload: object, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const sig = createHmac('sha256', secret).update(body).digest('base64url')
  return `${sig}.${body}`
}

describe('parseSignedRequest', () => {
  const payload = { algorithm: 'HMAC-SHA256', issued_at: 1700000000, user_id: '17841400000000000' }

  it('accepts a request signed with any of the secrets', () => {
    expect(parseSignedRequest(signed(payload, 'ig-secret'), ['meta-secret', 'ig-secret'])).toEqual({
      userId: '17841400000000000',
      issuedAt: 1700000000,
    })
  })

  it('accepts numeric user ids', () => {
    expect(parseSignedRequest(signed({ ...payload, user_id: 12345 }, 's'), ['s'])?.userId).toBe('12345')
  })

  it('rejects a wrong signature, a tampered payload or no secret', () => {
    const good = signed(payload, 'right')
    expect(parseSignedRequest(good, ['wrong'])).toBeNull()
    const [sig] = good.split('.')
    const forged = Buffer.from(JSON.stringify({ ...payload, user_id: 'someone-else' })).toString('base64url')
    expect(parseSignedRequest(`${sig}.${forged}`, ['right'])).toBeNull()
    expect(parseSignedRequest(good, [])).toBeNull()
    expect(parseSignedRequest(null, ['right'])).toBeNull()
    expect(parseSignedRequest('garbage', ['right'])).toBeNull()
  })

  it('rejects another algorithm or a missing user id', () => {
    expect(parseSignedRequest(signed({ ...payload, algorithm: 'HMAC-SHA1' }, 's'), ['s'])).toBeNull()
    expect(parseSignedRequest(signed({ algorithm: 'HMAC-SHA256' }, 's'), ['s'])).toBeNull()
  })
})

describe('helpers', () => {
  it('makes readable confirmation codes', () => {
    const code = newConfirmationCode()
    expect(code).toMatch(/^IGD-[A-HJ-NP-Z2-9]{10}$/)
    expect(newConfirmationCode()).not.toBe(code)
  })

  it('finds the chat-media path of a public storage URL', () => {
    expect(
      storagePathFromPublicUrl('https://x.supabase.co/storage/v1/object/public/chat-media/acc/inbound/a%20b.jpg?t=1'),
    ).toBe('acc/inbound/a b.jpg')
    expect(storagePathFromPublicUrl('https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1')).toBeNull()
    expect(storagePathFromPublicUrl(null)).toBeNull()
  })

  it('renders the status page in both languages and escapes the code', () => {
    const opts = { owner: 'Infra 360 TI SRL', site: 'https://agentesinlimite.com' }
    const done = deletionStatusHtml(
      {
        confirmationCode: 'IGD-ABCDEFGHJK',
        status: 'completed',
        reason: 'deletion_request',
        createdAt: '2026-11-27T15:00:00Z',
        purgeAfter: '2026-11-27T15:00:00Z',
        completedAt: '2026-11-27T16:00:00Z',
      },
      'IGD-ABCDEFGHJK',
      opts,
    )
    expect(done).toContain('Completada')
    expect(done).toContain('Completed')
    expect(done).toContain('Infra 360 TI SRL')
    expect(deletionStatusHtml(null, '<script>', opts)).not.toContain('<script>')
  })
})
