// Keyword rules on Facebook Page comments (module `facebook_comments`,
// migration 086; docs/meta-app-review/AUTOMATIZACION_COMENTARIOS.md):
// the feed webhook parsing, one private reply per comment within 7 days,
// nothing more until the person answers, idempotent by comment_id, and
// each Page only ever touches its own account's rules and rows.

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeDb, type FakeDb } from '@/lib/comments/fake-db'
import { PRIVATE_REPLY_WINDOW_MS } from '@/lib/comments/private-reply'

vi.mock('@/lib/modules-server', () => ({ accountModuleEnabled: vi.fn(async () => true) }))
vi.mock('@/lib/contacts/tag-events', () => ({ addContactTagAndDispatch: vi.fn(async () => {}) }))
vi.mock('@/lib/automations/engine', () => ({ runAutomationById: vi.fn(async () => {}) }))
vi.mock('@/lib/telegram/send', () => ({ notifyOwner: vi.fn(async () => {}) }))
vi.mock('@/lib/flows/admin-client', () => ({ supabaseAdmin: vi.fn() }))
vi.mock('@/lib/whatsapp/mirror-inbound-media', () => ({ mirrorInboundMedia: vi.fn() }))
vi.mock('@/lib/instagram/comment-ai', () => ({ classifyComment: vi.fn(async () => null) }))
vi.mock('@/lib/instagram/offers', () => ({ loadPostOffer: vi.fn(async () => null) }))
const igEngine = { text: vi.fn(async () => ({ whatsapp_message_id: 'm' })), media: vi.fn(async () => ({ whatsapp_message_id: 'm' })) }
vi.mock('@/lib/instagram/send', async (orig) => ({
  ...(await orig<typeof import('@/lib/instagram/send')>()),
  instagramEngineSendText: (...a: unknown[]) => igEngine.text(...(a as [])),
  instagramEngineSendMedia: (...a: unknown[]) => igEngine.media(...(a as [])),
  instagramEngineSendChoices: vi.fn(async () => ({ whatsapp_message_id: 'm' })),
}))
vi.mock('@/lib/instagram/contacts', () => ({
  findOrCreateContact: vi.fn(async () => ({ contact: { id: 'ig-contact' } })),
  findOrCreateConversation: vi.fn(async () => ({ conversation: { id: 'ig-conv' } })),
  saveSource: vi.fn(async () => {}),
}))
vi.mock('./contacts', () => ({
  findOrCreateContact: vi.fn(async (_db: unknown, _c: unknown, psid: string) => ({ contact: { id: `contact-${psid}` } })),
  findOrCreateConversation: vi.fn(async (_db: unknown, _c: unknown, contactId: string) => ({ conversation: { id: `conv-${contactId}` } })),
  saveSource: vi.fn(async () => {}),
}))
const fbEngine = { text: vi.fn(async () => ({ whatsapp_message_id: 'm' })), media: vi.fn(async () => ({ whatsapp_message_id: 'm' })) }
vi.mock('./send', async (orig) => ({
  ...(await orig<typeof import('./send')>()),
  messengerEngineSendText: (...a: unknown[]) => fbEngine.text(...(a as [])),
  messengerEngineSendMedia: (...a: unknown[]) => fbEngine.media(...(a as [])),
  rememberMessengerMid: vi.fn(),
}))
const privateReply = vi.fn()
const publicReply = vi.fn(async () => 'public-1')
vi.mock('./api', async (orig) => ({
  ...(await orig<typeof import('./api')>()),
  sendFacebookPrivateReply: (...a: unknown[]) => privateReply(...a),
  replyToFacebookComment: (...a: unknown[]) => publicReply(...(a as [])),
  fetchFacebookPost: vi.fn(async () => null),
  listFacebookPagePosts: vi.fn(async () => []),
}))

const { MessengerApiError, facebookPrivateReplyBody } = await import('./api')
const { processFacebookComments, deliverPendingFacebookRuleContent, facebookPublicReply, pruneOtherPagesPosts } = await import('./comments')
const { parseFacebookComments } = await import('./webhook')
const { deliverPendingRuleContent, processInstagramComments } = await import('@/lib/instagram/comments')

type Conn = Parameters<typeof processFacebookComments>[1]
const pageA = { accountId: 'acc-A', pageId: 'page-A', pageName: 'Negocio A', accessToken: 'token-A' } as unknown as Conn
const pageB = { accountId: 'acc-B', pageId: 'page-B', pageName: 'Negocio B', accessToken: 'token-B' } as unknown as Conn

const rule = {
  id: 'rule-fb',
  account_id: 'acc-A',
  name: 'Precio',
  channels: ['facebook'],
  facebook_public_reply: false,
  keywords: ['precio'],
  media_ids: [],
  public_replies: ['¡Gracias {{username}}! Te escribimos por Messenger.'],
  dm_opening: 'Toca el botón y te lo envío',
  dm_button_label: 'Enviarme el enlace',
  dm_text: 'Aquí está el catálogo',
  dm_link_url: 'https://example.com/catalogo',
  once_per_user: false,
  active: true,
}

const comment = (over: Partial<ReturnType<typeof parseFacebookComments>[number]> = {}) => ({
  commentId: 'page-A_post-1_c-1',
  postId: 'page-A_post-1',
  parentId: null,
  fromId: 'fb-user-1',
  fromName: 'Ana Pérez',
  text: 'PRECIO por favor',
  createdAt: Date.now(),
  permalink: null,
  ...over,
})

let fake: FakeDb
beforeEach(() => {
  fake = createFakeDb({
    instagram_keyword_rules: [{ ...rule }],
    accounts: [{ id: 'acc-A', instagram_settings: {} }, { id: 'acc-B', instagram_settings: {} }],
    instagram_comments: [],
    instagram_posts: [],
    messages: [],
    conversations: [],
  })
  fake.unique.instagram_comments = [['account_id', 'comment_id']]
  privateReply.mockReset()
  privateReply.mockResolvedValue({ mid: 'mid-1', recipientId: 'psid-1' })
  publicReply.mockClear()
  fbEngine.text.mockClear()
  fbEngine.media.mockClear()
  igEngine.text.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('parseFacebookComments (feed webhook)', () => {
  const entry = (changes: unknown[]) => ({ id: 'page-A', time: 1764400000, changes }) as Parameters<typeof parseFacebookComments>[0]
  const value = (over: Record<string, unknown> = {}) => ({
    item: 'comment',
    verb: 'add',
    comment_id: 'p_c1',
    post_id: 'page-A_p',
    parent_id: 'page-A_p',
    from: { id: 'u1', name: 'Ana' },
    message: 'precio',
    created_time: 1764400100,
    ...over,
  })

  it('keeps only new comments and reads created_time', () => {
    const out = parseFacebookComments(
      entry([
        { field: 'feed', value: value() },
        { field: 'feed', value: value({ comment_id: 'p_c2', verb: 'edited' }) },
        { field: 'feed', value: value({ comment_id: 'p_c3', verb: 'remove' }) },
        { field: 'feed', value: value({ comment_id: 'p_c4', item: 'reaction' }) },
        { field: 'feed', value: value({ comment_id: 'p_c5', item: 'status', verb: 'add' }) },
        { field: 'mention', value: value({ comment_id: 'p_c6' }) },
      ]),
    )
    expect(out.map((c) => c.commentId)).toEqual(['p_c1'])
    expect(out[0]).toMatchObject({ postId: 'page-A_p', parentId: null, fromId: 'u1', fromName: 'Ana', text: 'precio' })
    expect(out[0].createdAt).toBe(1764400100000)
  })

  it('drops the Page’s own comments and keeps the thread parent of a reply', () => {
    const out = parseFacebookComments(
      entry([
        { field: 'feed', value: value({ comment_id: 'p_own', from: { id: 'page-A', name: 'Negocio A' } }) },
        { field: 'feed', value: value({ comment_id: 'p_reply', parent_id: 'p_c1' }) },
      ]),
    )
    expect(out.map((c) => c.commentId)).toEqual(['p_reply'])
    expect(out[0].parentId).toBe('p_c1')
  })

  it('falls back to the entry time and ignores unpublished comments', () => {
    const out = parseFacebookComments(
      entry([
        { field: 'feed', value: value({ created_time: undefined }) },
        { field: 'feed', value: value({ comment_id: 'p_hidden', published: 0 }) },
      ]),
    )
    expect(out.map((c) => c.commentId)).toEqual(['p_c1'])
    expect(out[0].createdAt).toBe(1764400000000)
  })
})

describe('facebookPrivateReplyBody', () => {
  it('sends a button template with the rule postback, or plain text', () => {
    expect(facebookPrivateReplyBody('c-1', { text: 'Hola', button: { title: 'Enviarme el enlace', payload: 'IGRULE:r1' } })).toEqual({
      recipient: { comment_id: 'c-1' },
      message: {
        attachment: {
          type: 'template',
          payload: { template_type: 'button', text: 'Hola', buttons: [{ type: 'postback', title: 'Enviarme el enlace', payload: 'IGRULE:r1' }] },
        },
      },
    })
    expect(facebookPrivateReplyBody('c-1', { text: 'Hola' })).toEqual({ recipient: { comment_id: 'c-1' }, message: { text: 'Hola' } })
  })
})

describe('Facebook Page comment → one private reply', () => {
  it('sends exactly one private reply with the button and opens the Messenger chat', async () => {
    await processFacebookComments(fake.db, pageA, [comment()])
    expect(privateReply).toHaveBeenCalledTimes(1)
    const [pageId, token, commentId, msg] = privateReply.mock.calls[0]
    expect([pageId, token, commentId]).toEqual(['page-A', 'token-A', 'page-A_post-1_c-1'])
    expect(msg).toMatchObject({ text: 'Toca el botón y te lo envío', button: { title: 'Enviarme el enlace', payload: 'IGRULE:rule-fb' } })
    expect(JSON.stringify(msg)).not.toContain('example.com')
    expect(fake.tables.instagram_comments[0]).toMatchObject({
      channel: 'facebook',
      source: 'facebook',
      dm_status: 'awaiting_tap',
      rule_id: 'rule-fb',
      conversation_id: 'conv-contact-psid-1',
    })
    // Facebook rows never count toward Instagram's hourly DM budget.
    expect(fake.tables.instagram_comments[0].dm_sent_at).toBeUndefined()
    // No public reply unless the rule turns it on.
    expect(publicReply).not.toHaveBeenCalled()
    expect(fbEngine.text).not.toHaveBeenCalled()
  })

  it('posts the optional public reply with the first name when the rule asks for it', async () => {
    fake.tables.instagram_keyword_rules[0].facebook_public_reply = true
    await processFacebookComments(fake.db, pageA, [comment()])
    expect(publicReply).toHaveBeenCalledWith('token-A', 'page-A_post-1_c-1', '¡Gracias Ana! Te escribimos por Messenger.')
    expect(privateReply).toHaveBeenCalledTimes(1)
  })

  it('is idempotent by comment_id (a redelivered webhook sends nothing)', async () => {
    await processFacebookComments(fake.db, pageA, [comment()])
    await processFacebookComments(fake.db, pageA, [comment()])
    expect(privateReply).toHaveBeenCalledTimes(1)
    expect(fake.tables.instagram_comments).toHaveLength(1)
  })

  it('never answers a comment older than 7 days', async () => {
    await processFacebookComments(fake.db, pageA, [comment({ createdAt: Date.now() - PRIVATE_REPLY_WINDOW_MS })])
    expect(privateReply).not.toHaveBeenCalled()
    expect(fake.tables.instagram_comments[0]).toMatchObject({ dm_status: 'expired' })
  })

  it('falls back to the content only when Meta refused the button (still one message)', async () => {
    privateReply.mockRejectedValueOnce(new MessengerApiError('template not allowed', 400, 100))
    await processFacebookComments(fake.db, pageA, [comment()])
    expect(privateReply).toHaveBeenCalledTimes(2)
    expect(privateReply.mock.calls[1][3].text).toContain('https://example.com/catalogo')
    expect(privateReply.mock.calls[1][3].button).toBeUndefined()
    expect(fake.tables.instagram_comments[0]).toMatchObject({ dm_status: 'sent' })
  })

  it('never sends a second private reply after a network error', async () => {
    privateReply.mockRejectedValueOnce(new TypeError('fetch failed'))
    await processFacebookComments(fake.db, pageA, [comment()])
    expect(privateReply).toHaveBeenCalledTimes(1)
    expect(fake.tables.instagram_comments[0]).toMatchObject({ dm_status: 'failed' })
  })

  it('sends nothing else until the person answers, then delivers the content once', async () => {
    await processFacebookComments(fake.db, pageA, [comment()])
    expect(fbEngine.text).not.toHaveBeenCalled()
    const tap = { contactId: 'contact-psid-1', conversationId: 'conv-contact-psid-1', tappedRuleId: 'rule-fb' }
    expect(await deliverPendingFacebookRuleContent(fake.db, pageA, tap)).toBe(true)
    expect(fbEngine.text).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(fbEngine.text.mock.calls[0])).toContain('https://example.com/catalogo')
    expect(fake.tables.instagram_comments[0]).toMatchObject({ dm_status: 'delivered' })
    // A double tap, or a later message, delivers nothing more.
    await deliverPendingFacebookRuleContent(fake.db, pageA, tap)
    expect(await deliverPendingFacebookRuleContent(fake.db, pageA, { ...tap, tappedRuleId: null })).toBe(false)
    expect(fbEngine.text).toHaveBeenCalledTimes(1)
    // Instagram's sender never ran.
    expect(igEngine.text).not.toHaveBeenCalled()
  })

  it('a rule for Instagram only never answers a Facebook comment', async () => {
    fake.tables.instagram_keyword_rules[0].channels = ['instagram']
    await processFacebookComments(fake.db, pageA, [comment()])
    expect(privateReply).not.toHaveBeenCalled()
    expect(fake.tables.instagram_comments[0]).toMatchObject({ status: 'no_match' })
  })

  it('does nothing before migration 086 (no channel column)', async () => {
    fake.missingColumns.instagram_comments = ['channel']
    await processFacebookComments(fake.db, pageA, [comment()])
    expect(privateReply).not.toHaveBeenCalled()
    expect(fake.tables.instagram_comments).toHaveLength(0)
  })
})

describe('multi-tenant isolation', () => {
  it('a Page only uses its own account’s rules', async () => {
    // Account B has the matching rule; Page B's comment uses it, Page A's doesn't.
    fake.tables.instagram_keyword_rules = [{ ...rule, id: 'rule-B', account_id: 'acc-B' }]
    await processFacebookComments(fake.db, pageA, [comment()])
    expect(privateReply).not.toHaveBeenCalled()
    expect(fake.tables.instagram_comments[0]).toMatchObject({ account_id: 'acc-A', status: 'no_match' })

    await processFacebookComments(fake.db, pageB, [comment({ commentId: 'page-B_post-9_c-1', postId: 'page-B_post-9' })])
    expect(privateReply).toHaveBeenCalledTimes(1)
    expect(privateReply.mock.calls[0].slice(0, 2)).toEqual(['page-B', 'token-B'])
    expect(fake.tables.instagram_comments[1]).toMatchObject({ account_id: 'acc-B', rule_id: 'rule-B' })
  })

  it('the same comment id in two accounts is two separate rows', async () => {
    fake.tables.instagram_keyword_rules.push({ ...rule, id: 'rule-B', account_id: 'acc-B' })
    await processFacebookComments(fake.db, pageA, [comment()])
    await processFacebookComments(fake.db, pageB, [comment()])
    expect(fake.tables.instagram_comments.map((r) => r.account_id)).toEqual(['acc-A', 'acc-B'])
    expect(privateReply).toHaveBeenCalledTimes(2)
  })

  it('a tap on Page A never delivers account B’s pending content', async () => {
    fake.tables.instagram_keyword_rules.push({ ...rule, id: 'rule-B', account_id: 'acc-B' })
    fake.tables.instagram_comments.push({
      id: 'b-1',
      account_id: 'acc-B',
      channel: 'facebook',
      comment_id: 'x',
      rule_id: 'rule-B',
      dm_status: 'awaiting_tap',
      conversation_id: 'conv-shared',
      created_at: new Date().toISOString(),
    })
    const delivered = await deliverPendingFacebookRuleContent(fake.db, pageA, {
      contactId: 'c',
      conversationId: 'conv-shared',
      tappedRuleId: 'rule-B',
    })
    expect(delivered).toBe(false)
    expect(fbEngine.text).not.toHaveBeenCalled()
    expect(fake.tables.instagram_comments[0]).toMatchObject({ dm_status: 'awaiting_tap' })
  })
})

describe('Instagram stays separate', () => {
  it('a Facebook-only rule never answers an Instagram comment', async () => {
    const igPrivate = vi.fn()
    const igConn = { accountId: 'acc-A', igUserId: 'ig-A', username: 'negocio', accessToken: 'ig-token' } as unknown as Parameters<
      typeof processInstagramComments
    >[1]
    await processInstagramComments(fake.db, igConn, [
      { commentId: 'ig-c', mediaId: null, mediaProductType: null, parentId: null, igsid: 'u', username: 'ana', text: 'precio', source: 'comment', createdAt: Date.now() },
    ])
    expect(igPrivate).not.toHaveBeenCalled()
    expect(privateReply).not.toHaveBeenCalled()
    expect(fake.tables.instagram_comments[0]).toMatchObject({ comment_id: 'ig-c', status: 'no_match' })
  })

  it('an Instagram tap never delivers a Facebook-only rule nor claims a pending Facebook row', async () => {
    await processFacebookComments(fake.db, pageA, [comment()])
    const tap = {
      accountId: 'acc-A',
      igsid: 'fb-user-1',
      contactId: 'contact-psid-1',
      conversationId: 'conv-contact-psid-1',
      tappedRuleId: 'rule-fb',
    }
    expect(await deliverPendingRuleContent(fake.db, tap)).toBe(false)
    expect(igEngine.text).not.toHaveBeenCalled()
    // Even with a rule on both channels, the Facebook row stays for Messenger.
    fake.tables.instagram_keyword_rules[0].channels = ['instagram', 'facebook']
    await deliverPendingRuleContent(fake.db, tap)
    expect(fake.tables.instagram_comments[0]).toMatchObject({ dm_status: 'awaiting_tap' })
  })
})

describe('facebookPublicReply', () => {
  it('uses the first name for {{username}}', () => {
    expect(facebookPublicReply(['Hola {{username}}'], 'María José Rodríguez', () => 0)).toBe('Hola María')
    expect(facebookPublicReply(['Hola {{username}}'], 'www.spam.com/x Pérez', () => 0)).toBe('Hola wwwspamcomx')
    expect(facebookPublicReply(['Hola {{username}}'], '@otra 555', () => 0)).toBe('Hola otra')
    expect(facebookPublicReply([], 'Ana', () => 0)).toBeNull()
  })
})

describe('pruneOtherPagesPosts', () => {
  it('drops the posts and comments of a Page that is no longer connected', async () => {
    const db = createFakeDb({
      instagram_posts: [
        { account_id: 'acc-A', media_id: 'page-new_1', channel: 'facebook' },
        { account_id: 'acc-A', media_id: 'page-old_1', channel: 'facebook' },
        { account_id: 'acc-A', media_id: '1789', channel: 'instagram' },
        { account_id: 'acc-B', media_id: 'page-old_2', channel: 'facebook' },
      ],
      instagram_comments: [
        { account_id: 'acc-A', comment_id: 'c1', media_id: 'page-old_1', channel: 'facebook' },
        { account_id: 'acc-A', comment_id: 'c2', media_id: 'page-new_1', channel: 'facebook' },
      ],
    })
    const conn = { accountId: 'acc-A', pageId: 'page-new', accessToken: 't' } as Parameters<typeof pruneOtherPagesPosts>[1]
    expect(await pruneOtherPagesPosts(db.db, conn)).toEqual(['page-old_1'])
    expect(db.tables.instagram_posts.map((p) => p.media_id)).toEqual(['page-new_1', '1789', 'page-old_2'])
    expect(db.tables.instagram_comments.map((c) => c.comment_id)).toEqual(['c2'])
  })
})
