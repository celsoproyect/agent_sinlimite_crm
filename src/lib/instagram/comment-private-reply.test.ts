// Meta's private-reply rules on Instagram comments (audit 2026-11-29,
// docs/meta-app-review/AUTOMATIZACION_COMENTARIOS.md): one private reply
// per comment, only within 7 days, nothing more until the person answers,
// idempotent by comment_id, never to our own comments.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeDb, type FakeDb } from '@/lib/comments/fake-db'
import {
  canStillReplyPrivately,
  isMetaRefusal,
  PRIVATE_REPLY_SAFETY_MS,
  PRIVATE_REPLY_WINDOW_MS,
  toEpochMs,
} from '@/lib/comments/private-reply'

vi.mock('@/lib/modules-server', () => ({ accountModuleEnabled: vi.fn(async () => true) }))
vi.mock('@/lib/contacts/tag-events', () => ({ addContactTagAndDispatch: vi.fn(async () => {}) }))
vi.mock('@/lib/automations/engine', () => ({ runAutomationById: vi.fn(async () => {}) }))
vi.mock('@/lib/telegram/send', () => ({ notifyOwner: vi.fn(async () => {}) }))
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: vi.fn() }))
vi.mock('@/lib/whatsapp/mirror-inbound-media', () => ({ mirrorInboundMedia: vi.fn() }))
vi.mock('./comment-ai', () => ({ classifyComment: vi.fn(async () => null) }))
vi.mock('./offers', () => ({ loadPostOffer: vi.fn(async () => null) }))
vi.mock('./contacts', () => ({
  findOrCreateContact: vi.fn(async (_db: unknown, _c: unknown, igsid: string) => ({ contact: { id: `contact-${igsid}` } })),
  findOrCreateConversation: vi.fn(async (_db: unknown, _c: unknown, contactId: string) => ({ conversation: { id: `conv-${contactId}` } })),
  saveSource: vi.fn(async () => {}),
}))
const engine = { text: vi.fn(async () => ({ whatsapp_message_id: 'm' })), media: vi.fn(async () => ({ whatsapp_message_id: 'm' })) }
vi.mock('./send', async (orig) => ({
  ...(await orig<typeof import('./send')>()),
  instagramEngineSendText: (...a: unknown[]) => engine.text(...(a as [])),
  instagramEngineSendMedia: (...a: unknown[]) => engine.media(...(a as [])),
  instagramEngineSendChoices: vi.fn(async () => ({ whatsapp_message_id: 'm' })),
}))
const privateReply = vi.fn()
const readable = vi.fn()
vi.mock('./api', async (orig) => ({
  ...(await orig<typeof import('./api')>()),
  instagramMediaReadable: (...a: unknown[]) => readable(...a),
  sendInstagramPrivateReply: (...a: unknown[]) => privateReply(...a),
  replyToInstagramComment: vi.fn(async () => 'public-1'),
  fetchInstagramMedia: vi.fn(async () => null),
  fetchInstagramUser: vi.fn(async () => null),
}))

const { InstagramApiError } = await import('./api')
const { processInstagramComments, deliverPendingRuleContent, drainInstagramDmQueue, pruneForeignInstagramPosts } = await import('./comments')
const { parseInstagramComments } = await import('./webhook')

const conn = {
  accountId: 'acc-A',
  igUserId: 'ig-A',
  username: 'negocio',
  accessToken: 'token-A',
} as unknown as Parameters<typeof processInstagramComments>[1]

const rule = {
  id: 'rule-1',
  account_id: 'acc-A',
  name: 'Precio',
  keywords: ['precio'],
  media_ids: [],
  public_replies: [],
  dm_opening: 'Toca el botón y te lo envío',
  dm_button_label: 'Enviarme el enlace',
  dm_text: 'Aquí está el catálogo',
  dm_link_url: 'https://example.com/catalogo',
  once_per_user: false,
  active: true,
}

const comment = (over: Partial<ReturnType<typeof parseInstagramComments>[number]> = {}) => ({
  commentId: 'c-1',
  mediaId: null,
  mediaProductType: null,
  parentId: null,
  igsid: 'user-1',
  username: 'ana',
  text: 'PRECIO por favor',
  source: 'comment' as const,
  createdAt: Date.now(),
  ...over,
})

let fake: FakeDb
beforeEach(() => {
  fake = createFakeDb({
    instagram_keyword_rules: [{ ...rule }],
    accounts: [{ id: 'acc-A', instagram_settings: {} }],
    instagram_comments: [],
    messages: [],
  })
  fake.unique.instagram_comments = [['account_id', 'comment_id']]
  privateReply.mockReset()
  privateReply.mockResolvedValue({ mid: 'mid-1', recipientId: 'user-1' })
  engine.text.mockClear()
  engine.media.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('private-reply helpers', () => {
  it('reads seconds, ms and ISO times', () => {
    expect(toEpochMs(1764400000)).toBe(1764400000000)
    expect(toEpochMs(1764400000000)).toBe(1764400000000)
    expect(toEpochMs('1764400000')).toBe(1764400000000)
    expect(toEpochMs('2026-11-29T12:00:00Z')).toBe(Date.parse('2026-11-29T12:00:00Z'))
    expect(toEpochMs(null)).toBeNull()
    expect(toEpochMs('nope')).toBeNull()
  })
  it('stops one hour before Meta’s 7 days', () => {
    const now = Date.parse('2026-11-29T12:00:00Z')
    expect(canStillReplyPrivately(now - 60_000, now)).toBe(true)
    expect(canStillReplyPrivately(now - (PRIVATE_REPLY_WINDOW_MS - PRIVATE_REPLY_SAFETY_MS - 60_000), now)).toBe(true)
    expect(canStillReplyPrivately(now - (PRIVATE_REPLY_WINDOW_MS - PRIVATE_REPLY_SAFETY_MS), now)).toBe(false)
    expect(canStillReplyPrivately(now - PRIVATE_REPLY_WINDOW_MS - 1, now)).toBe(false)
    expect(canStillReplyPrivately(null, now)).toBe(true)
  })
  it('only treats a 4xx answer from Meta as a refusal', () => {
    expect(isMetaRefusal(new InstagramApiError('x', 400, 100))).toBe(true)
    expect(isMetaRefusal(new InstagramApiError('x', 500))).toBe(false)
    expect(isMetaRefusal(new TypeError('fetch failed'))).toBe(false)
    expect(isMetaRefusal('x')).toBe(false)
  })
})

describe('Instagram comment → one private reply', () => {
  it('sends exactly one private reply with the button and waits for the tap', async () => {
    await processInstagramComments(fake.db, conn, [comment()])
    expect(privateReply).toHaveBeenCalledTimes(1)
    const [token, commentId, msg] = privateReply.mock.calls[0]
    expect(token).toBe('token-A')
    expect(commentId).toBe('c-1')
    expect(msg).toMatchObject({ kind: 'text', text: 'Toca el botón y te lo envío', quickReplies: [{ title: 'Enviarme el enlace', payload: 'IGRULE:rule-1' }] })
    expect(fake.tables.instagram_comments[0]).toMatchObject({ comment_id: 'c-1', dm_status: 'awaiting_tap', rule_id: 'rule-1' })
    // The link never went with the opening: it waits for the person.
    expect(JSON.stringify(msg)).not.toContain('example.com')
    expect(engine.text).not.toHaveBeenCalled()
  })

  it('is idempotent by comment_id (a redelivered webhook sends nothing)', async () => {
    await processInstagramComments(fake.db, conn, [comment()])
    await processInstagramComments(fake.db, conn, [comment()])
    expect(privateReply).toHaveBeenCalledTimes(1)
    expect(fake.tables.instagram_comments).toHaveLength(1)
  })

  it('never answers a comment older than 7 days', async () => {
    await processInstagramComments(fake.db, conn, [comment({ createdAt: Date.now() - PRIVATE_REPLY_WINDOW_MS })])
    expect(privateReply).not.toHaveBeenCalled()
    expect(fake.tables.instagram_comments[0]).toMatchObject({ dm_status: 'expired' })
  })

  it('falls back to the content only when Meta refused the button (still one message)', async () => {
    privateReply.mockRejectedValueOnce(new InstagramApiError('quick replies not allowed', 400, 100))
    await processInstagramComments(fake.db, conn, [comment()])
    expect(privateReply).toHaveBeenCalledTimes(2)
    expect(privateReply.mock.calls[1][2].text).toContain('https://example.com/catalogo')
    expect(fake.tables.instagram_comments[0]).toMatchObject({ dm_status: 'sent' })
  })

  it('never sends a second private reply after a network error (the first may have arrived)', async () => {
    privateReply.mockRejectedValueOnce(new TypeError('fetch failed'))
    await processInstagramComments(fake.db, conn, [comment()])
    expect(privateReply).toHaveBeenCalledTimes(1)
    expect(fake.tables.instagram_comments[0]).toMatchObject({ dm_status: 'failed' })
  })

  it('sends nothing else until the person answers, then delivers the content once', async () => {
    await processInstagramComments(fake.db, conn, [comment()])
    await drainInstagramDmQueue(fake.db)
    expect(privateReply).toHaveBeenCalledTimes(1)
    expect(engine.text).not.toHaveBeenCalled()

    const tap = { accountId: 'acc-A', igsid: 'user-1', contactId: 'contact-user-1', conversationId: 'conv-contact-user-1', tappedRuleId: 'rule-1' }
    expect(await deliverPendingRuleContent(fake.db, tap)).toBe(true)
    expect(engine.text).toHaveBeenCalledTimes(1)
    expect(fake.tables.instagram_comments[0]).toMatchObject({ dm_status: 'delivered' })
    // A double tap delivers nothing more.
    await deliverPendingRuleContent(fake.db, { ...tap, tappedRuleId: null })
    expect(engine.text).toHaveBeenCalledTimes(1)
  })

  it('a queued reply that waited past the deadline expires instead of going', async () => {
    fake.tables.instagram_comments.push({
      id: 'q-1',
      account_id: 'acc-A',
      comment_id: 'c-old',
      igsid: 'user-2',
      rule_id: 'rule-1',
      dm_status: 'queued',
      created_at: new Date(Date.now() - PRIVATE_REPLY_WINDOW_MS + PRIVATE_REPLY_SAFETY_MS / 2).toISOString(),
    })
    await drainInstagramDmQueue(fake.db)
    expect(privateReply).not.toHaveBeenCalled()
    expect(fake.tables.instagram_comments[0]).toMatchObject({ dm_status: 'expired' })
  })
})

describe('parseInstagramComments', () => {
  it('drops the account’s own comments and carries the webhook time', () => {
    const out = parseInstagramComments(
      {
        id: 'ig-A',
        time: 1764400000,
        changes: [
          { field: 'comments', value: { id: 'c1', text: 'precio', from: { id: 'u1', username: 'ana' }, media: { id: 'm1' } } },
          { field: 'comments', value: { id: 'c2', text: 'gracias', from: { id: 'ig-A', username: 'negocio' }, media: { id: 'm1' } } },
        ],
      },
      'negocio',
    )
    expect(out.map((c) => c.commentId)).toEqual(['c1'])
    expect(out[0].createdAt).toBe(1764400000000)
  })
})

describe('pruneForeignInstagramPosts (posts of an account connected before)', () => {
  it('drops posts the connected account cannot read, with their comments; keeps the rest', async () => {
    fake.tables.instagram_posts = [
      { account_id: 'acc-A', media_id: 'now-1', channel: 'instagram' },
      { account_id: 'acc-A', media_id: 'old-1', channel: 'instagram' },
      { account_id: 'acc-A', media_id: 'unsure', channel: 'instagram' },
      { account_id: 'acc-A', media_id: 'page_1', channel: 'facebook' },
      { account_id: 'acc-B', media_id: 'old-1', channel: 'instagram' },
    ]
    fake.tables.instagram_comments.push(
      { account_id: 'acc-A', comment_id: 'x1', media_id: 'old-1' },
      { account_id: 'acc-A', comment_id: 'x2', media_id: 'now-1' },
    )
    readable.mockImplementation(async (_t: string, id: string) => (id === 'old-1' ? false : null))
    expect(await pruneForeignInstagramPosts(fake.db, conn, new Set(['now-1']))).toEqual(['old-1'])
    // Listed posts and Facebook rows are never re-checked.
    expect(readable.mock.calls.map((c) => c[1])).toEqual(['old-1', 'unsure'])
    expect(fake.tables.instagram_posts.map((p) => `${p.account_id}:${p.media_id}`)).toEqual([
      'acc-A:now-1',
      'acc-A:unsure',
      'acc-A:page_1',
      'acc-B:old-1',
    ])
    expect(fake.tables.instagram_comments.map((c) => c.comment_id)).toEqual(['x2'])
  })
})
