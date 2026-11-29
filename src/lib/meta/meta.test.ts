import { describe, expect, it } from 'vitest'
import { DEFAULT_META_GRAPH_VERSION, metaGraphVersion, whatsappGraphVersion } from './graph'
import { HUMAN_AGENT_WINDOW_MS, STANDARD_WINDOW_MS, humanReplyFields, messagingWindow } from './window'
import { safeErrorSummary } from './log'

describe('metaGraphVersion', () => {
  it('defaults to the current version', () => {
    expect(metaGraphVersion(undefined)).toBe(DEFAULT_META_GRAPH_VERSION)
    expect(metaGraphVersion('')).toBe(DEFAULT_META_GRAPH_VERSION)
  })
  it('normalizes the env var', () => {
    expect(metaGraphVersion('v28.0')).toBe('v28.0')
    expect(metaGraphVersion('28')).toBe('v28.0')
    expect(metaGraphVersion(' 28.1 ')).toBe('v28.1')
  })
  it('ignores garbage instead of building a broken URL', () => {
    expect(metaGraphVersion('latest')).toBe(DEFAULT_META_GRAPH_VERSION)
    expect(metaGraphVersion('v28.0/../me')).toBe(DEFAULT_META_GRAPH_VERSION)
  })
})

describe('whatsappGraphVersion', () => {
  it('follows META_GRAPH_VERSION and defaults to v27.0', () => {
    expect(whatsappGraphVersion({})).toBe('v27.0')
    expect(whatsappGraphVersion({ META_GRAPH_VERSION: 'v28.0' })).toBe('v28.0')
  })
  it('WHATSAPP_GRAPH_VERSION overrides it (rollback to v21.0)', () => {
    expect(whatsappGraphVersion({ META_GRAPH_VERSION: 'v27.0', WHATSAPP_GRAPH_VERSION: 'v21.0' })).toBe('v21.0')
    expect(whatsappGraphVersion({ META_GRAPH_VERSION: 'v27.0', WHATSAPP_GRAPH_VERSION: ' ' })).toBe('v27.0')
  })
})

describe('messagingWindow', () => {
  const now = new Date('2026-11-20T12:00:00Z')
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString()

  it('is open within 24 hours', () => {
    expect(messagingWindow(ago(60_000), now)).toBe('open')
    expect(messagingWindow(ago(STANDARD_WINDOW_MS), now)).toBe('open')
  })
  it('only lets a person answer from 24 hours to 7 days', () => {
    expect(messagingWindow(ago(STANDARD_WINDOW_MS + 1), now)).toBe('human_agent')
    expect(messagingWindow(ago(HUMAN_AGENT_WINDOW_MS), now)).toBe('human_agent')
  })
  it('is closed after 7 days or without a customer message', () => {
    expect(messagingWindow(ago(HUMAN_AGENT_WINDOW_MS + 1), now)).toBe('closed')
    expect(messagingWindow(null, now)).toBe('closed')
    expect(messagingWindow('not a date', now)).toBe('closed')
  })
  it('tags human replies only inside the human agent window', () => {
    expect(humanReplyFields('open')).toEqual({ messaging_type: 'RESPONSE' })
    expect(humanReplyFields('human_agent')).toEqual({ messaging_type: 'MESSAGE_TAG', tag: 'HUMAN_AGENT' })
  })
})

describe('safeErrorSummary', () => {
  it('keeps Meta error codes and drops payload echoes', () => {
    const err = Object.assign(new Error('Invalid OAuth access token'), {
      status: 400,
      code: 190,
      subcode: 463,
      fbtraceId: 'AbC123',
      details: 'Failing row contains (hola, mi número es 809...)',
      hint: 'customer text',
      accessToken: 'EAAG-secret-token',
    })
    const out = safeErrorSummary(err)
    expect(out).toEqual({ status: 400, code: 190, subcode: 463, fbtrace_id: 'AbC123', message: 'Invalid OAuth access token' })
    expect(JSON.stringify(out)).not.toContain('809')
    expect(JSON.stringify(out)).not.toContain('EAAG')
  })
  it('handles Supabase errors, strings and nullish values', () => {
    expect(safeErrorSummary({ code: '23505', message: 'duplicate key', details: 'Key (text)=(secret)' })).toEqual({
      code: '23505',
      message: 'duplicate key',
    })
    expect(safeErrorSummary('boom')).toEqual({ message: 'boom' })
    expect(safeErrorSummary(null)).toEqual({})
  })
})
