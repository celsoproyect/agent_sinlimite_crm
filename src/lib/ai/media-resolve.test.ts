import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { fetchPublicMedia, isFetchableMediaUrl } from './media-resolve'

const fetchMock = vi.fn()

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://10.0.0.5:8000')
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const PUBLIC = 'https://93.184.216.34/media/photo.jpg'

describe('isFetchableMediaUrl', () => {
  it('refuses internal and non-http targets', async () => {
    expect(await isFetchableMediaUrl('http://127.0.0.1/x')).toBe(false)
    expect(await isFetchableMediaUrl('http://169.254.169.254/latest/meta-data')).toBe(false)
    expect(await isFetchableMediaUrl('http://192.168.1.10/a.png')).toBe(false)
    expect(await isFetchableMediaUrl('http://localhost:3000/a.png')).toBe(false)
    expect(await isFetchableMediaUrl('http://[::1]/a.png')).toBe(false)
    expect(await isFetchableMediaUrl('file:///etc/passwd')).toBe(false)
    expect(await isFetchableMediaUrl('ftp://93.184.216.34/a')).toBe(false)
    expect(await isFetchableMediaUrl('https://user:pw@93.184.216.34/a')).toBe(false)
    expect(await isFetchableMediaUrl('not a url')).toBe(false)
  })

  it('allows public hosts and our own Supabase origin', async () => {
    expect(await isFetchableMediaUrl(PUBLIC)).toBe(true)
    expect(
      await isFetchableMediaUrl('http://10.0.0.5:8000/storage/v1/object/public/chat-media/account-a/x.jpg'),
    ).toBe(true)
  })
})

describe('fetchPublicMedia', () => {
  it('never fetches a private address', async () => {
    expect(await fetchPublicMedia('http://127.0.0.1:5432/')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('returns the bytes of a public URL', async () => {
    fetchMock.mockResolvedValue(new Response('abc', { headers: { 'content-type': 'image/jpeg' } }))
    const out = await fetchPublicMedia(PUBLIC)
    expect(out?.contentType).toBe('image/jpeg')
    expect(out?.buffer.toString()).toBe('abc')
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: 'manual' })
  })

  it('does not follow a redirect into a private range', async () => {
    fetchMock.mockResolvedValue(
      new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest' } }),
    )
    expect(await fetchPublicMedia(PUBLIC)).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('follows a redirect to another public URL', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 301, headers: { location: '/moved.jpg' } }))
      .mockResolvedValueOnce(new Response('ok', { headers: { 'content-type': 'image/png' } }))
    const out = await fetchPublicMedia(PUBLIC)
    expect(out?.buffer.toString()).toBe('ok')
    expect(fetchMock.mock.calls[1][0]).toBe('https://93.184.216.34/moved.jpg')
  })

  it('drops a body over the size cap', async () => {
    fetchMock.mockResolvedValue(new Response('0123456789'))
    expect(await fetchPublicMedia(PUBLIC, { maxBytes: 5 })).toBeNull()
    fetchMock.mockResolvedValue(new Response('0123456789', { headers: { 'content-length': '10' } }))
    expect(await fetchPublicMedia(PUBLIC, { maxBytes: 5 })).toBeNull()
  })

  it('returns null on a failed response', async () => {
    fetchMock.mockResolvedValue(new Response('nope', { status: 404 }))
    expect(await fetchPublicMedia(PUBLIC)).toBeNull()
  })
})
