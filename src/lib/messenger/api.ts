// ============================================================
// Facebook Messenger through a Facebook Page (module `messenger`,
// migration 085). The business connects with Facebook Login for
// Business on the main Meta app (not the Instagram app):
//   META_APP_ID / META_APP_SECRET    App settings → Basic
//   META_FB_LOGIN_CONFIG_ID          Facebook Login for Business →
//                                    Configurations (permissions below)
//   META_WEBHOOK_VERIFY_TOKEN        any string, typed in Meta too
//   META_GRAPH_VERSION               optional, default v27.0
// Redirect URI: <base>/api/integrations/messenger/callback
// Webhook URL:  <base>/api/messenger/webhook (object "page")
//
// Flow: dialog → code → user token → long-lived user token →
// /me/accounts (the Pages and their Page tokens, which don't expire when
// they come from a long-lived user token) → the chosen Page is
// subscribed to the webhooks and its Page token is saved encrypted.
// ============================================================

import { createHmac, timingSafeEqual } from 'node:crypto'
import { appBaseUrl } from '@/lib/google-calendar/oauth'
import { metaGraphVersion } from '@/lib/meta/graph'
import { logMetaWarning } from '@/lib/meta/log'
import { humanReplyFields, type MessagingWindow } from '@/lib/meta/window'

const STATE_MAX_AGE_MS = 15 * 60 * 1000

function graphBase(): string {
  return `https://graph.facebook.com/${metaGraphVersion()}`
}

/**
 * What the Facebook Login for Business configuration must grant. The two
 * engagement permissions are for keyword rules on Page comments (module
 * `facebook_comments`, migration 086): read the Page's posts and comments,
 * and post the optional public reply under a comment.
 */
export const MESSENGER_PERMISSIONS = [
  'pages_show_list',
  'pages_messaging',
  'pages_manage_metadata',
  'pages_read_engagement',
  'pages_manage_engagement',
  'business_management',
] as const

/**
 * Page webhook fields the app subscribes each connected Page to: the
 * Messenger inbox, plus `feed` for new comments on the Page's posts
 * (only comments are processed; posts, reactions and edits are ignored).
 */
export const MESSENGER_WEBHOOK_FIELDS = [
  'messages',
  'messaging_postbacks',
  'message_echoes',
  'message_reads',
  'messaging_referrals',
  'feed',
] as const

/** The fields without `feed`, for a Page whose token can't subscribe to it. */
export const MESSENGER_INBOX_FIELDS = MESSENGER_WEBHOOK_FIELDS.filter((f) => f !== 'feed')

export function messengerConfigured(): boolean {
  return !!process.env.META_APP_ID && !!process.env.META_APP_SECRET
}

export function messengerRedirectUri(): string {
  return `${appBaseUrl()}/api/integrations/messenger/callback`
}

function appSecret(): string {
  return process.env.META_APP_SECRET ?? ''
}

function sign(payload: string): string {
  // Prefixed so a Messenger state can never pass as another flow's.
  return createHmac('sha256', appSecret()).update(`messenger:${payload}`).digest('base64url')
}

/** Signed OAuth `state` (anti-CSRF) tying the callback to the account and user that started it. */
export function signMessengerState(accountId: string, userId: string, now: number = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ a: accountId, u: userId, t: now })).toString('base64url')
  return `${payload}.${sign(payload)}`
}

export function verifyMessengerState(
  state: string | null,
  now: number = Date.now(),
): { accountId: string; userId: string } | null {
  if (!state || !appSecret()) return null
  const [payload, mac, extra] = state.split('.')
  if (!payload || !mac || extra !== undefined) return null
  const expected = Buffer.from(sign(payload))
  const given = Buffer.from(mac)
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null
  try {
    const { a, u, t } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    if (typeof a !== 'string' || typeof u !== 'string' || typeof t !== 'number') return null
    if (now - t > STATE_MAX_AGE_MS || t > now + 60_000) return null
    return { accountId: a, userId: u }
  } catch {
    return null
  }
}

/**
 * The Facebook Login for Business dialog. With META_FB_LOGIN_CONFIG_ID
 * the configuration decides the permissions (Meta's recommended way);
 * without it, the permissions are asked as a classic scope.
 */
export function buildMessengerAuthUrl(state: string): string {
  const configId = process.env.META_FB_LOGIN_CONFIG_ID?.trim()
  const params = new URLSearchParams({
    client_id: process.env.META_APP_ID ?? '',
    redirect_uri: messengerRedirectUri(),
    response_type: 'code',
    state,
  })
  if (configId) {
    params.set('config_id', configId)
    params.set('override_default_response_type', 'true')
  } else {
    params.set('scope', MESSENGER_PERMISSIONS.join(','))
  }
  return `https://www.facebook.com/${metaGraphVersion()}/dialog/oauth?${params.toString()}`
}

export class MessengerApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: number,
    readonly subcode?: number,
    readonly fbtraceId?: string,
  ) {
    super(message)
    this.name = 'MessengerApiError'
  }
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  return (await res.json().catch(() => ({}))) as Record<string, unknown>
}

function apiError(res: Response, json: Record<string, unknown>, what: string): MessengerApiError {
  const err = (json.error ?? {}) as { message?: string; code?: number; error_subcode?: number; fbtrace_id?: string }
  return new MessengerApiError(
    `Messenger ${what}: ${err.message || `HTTP ${res.status}`}`,
    res.status,
    err.code,
    err.error_subcode,
    err.fbtrace_id,
  )
}

/** appsecret_proof: Meta accepts it on every call and requires it when "Require App Secret" is on. */
export function appSecretProof(accessToken: string, secret: string = appSecret()): string {
  return createHmac('sha256', secret).update(accessToken).digest('hex')
}

async function graph(
  path: string,
  accessToken: string,
  init: { method?: 'GET' | 'POST' | 'DELETE'; query?: Record<string, string>; body?: unknown } = {},
): Promise<Record<string, unknown>> {
  const url = new URL(`${graphBase()}/${path}`)
  for (const [k, v] of Object.entries(init.query ?? {})) url.searchParams.set(k, v)
  if (appSecret()) url.searchParams.set('appsecret_proof', appSecretProof(accessToken))
  const res = await fetch(url, {
    method: init.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  })
  const json = await readJson(res)
  if (!res.ok) throw apiError(res, json, path.split('?')[0])
  return json
}

/** Code → user token → long-lived user token (about 60 days). */
export async function exchangeMessengerCode(code: string): Promise<{ userToken: string }> {
  const res = await fetch(
    `${graphBase()}/oauth/access_token?${new URLSearchParams({
      client_id: process.env.META_APP_ID ?? '',
      client_secret: appSecret(),
      redirect_uri: messengerRedirectUri(),
      code,
    })}`,
  )
  const json = await readJson(res)
  if (!res.ok) throw apiError(res, json, 'code exchange')
  const shortToken = json.access_token as string | undefined
  if (!shortToken) throw new MessengerApiError('Messenger code exchange: no access token', res.status)

  const longRes = await fetch(
    `${graphBase()}/oauth/access_token?${new URLSearchParams({
      grant_type: 'fb_exchange_token',
      client_id: process.env.META_APP_ID ?? '',
      client_secret: appSecret(),
      fb_exchange_token: shortToken,
    })}`,
  )
  const longJson = await readJson(longRes)
  if (!longRes.ok) throw apiError(longRes, longJson, 'long-lived token')
  return { userToken: (longJson.access_token as string) || shortToken }
}

/** The Facebook user's app-scoped id: what Meta's deauthorize/deletion callbacks carry. */
export async function fetchFacebookUserId(userToken: string): Promise<string | null> {
  try {
    const json = await graph('me', userToken, { query: { fields: 'id' } })
    return json.id != null ? String(json.id) : null
  } catch (err) {
    logMetaWarning('messenger', 'reading the Facebook user failed', err)
    return null
  }
}

export interface FacebookPage {
  id: string
  name: string
  pictureUrl: string | null
  /** Never sent to the browser. */
  accessToken: string
  canMessage: boolean
}

/** The Pages this person granted, with their Page tokens. */
export async function listFacebookPages(userToken: string): Promise<FacebookPage[]> {
  const out: FacebookPage[] = []
  let after: string | null = null
  for (let i = 0; i < 10; i++) {
    const query: Record<string, string> = { fields: 'id,name,access_token,tasks,picture{url}', limit: '100' }
    if (after) query.after = after
    const json = await graph('me/accounts', userToken, { query })
    const data = (json.data as Record<string, unknown>[] | undefined) ?? []
    for (const p of data) {
      if (!p.id || !p.access_token) continue
      const tasks = Array.isArray(p.tasks) ? (p.tasks as string[]) : []
      const picture = (p.picture as { data?: { url?: string } } | undefined)?.data?.url ?? null
      out.push({
        id: String(p.id),
        name: (p.name as string) || String(p.id),
        pictureUrl: picture,
        accessToken: p.access_token as string,
        // MESSAGING (or MANAGE) is the Page role that can answer chats.
        canMessage: tasks.length === 0 || tasks.includes('MESSAGING') || tasks.includes('MANAGE'),
      })
    }
    const paging = json.paging as { cursors?: { after?: string }; next?: string } | undefined
    after = paging?.next ? (paging.cursors?.after ?? null) : null
    if (!after || data.length === 0) break
  }
  return out
}

/**
 * Subscribes this app to the Page's webhooks, `feed` included. When Meta
 * refuses `feed` (the person didn't grant the engagement permissions),
 * the Messenger inbox still connects without it. Returns whether `feed`
 * is on.
 */
export async function subscribeMessengerPage(pageId: string, pageToken: string): Promise<{ feed: boolean }> {
  try {
    await graph(`${pageId}/subscribed_apps`, pageToken, {
      method: 'POST',
      query: { subscribed_fields: MESSENGER_WEBHOOK_FIELDS.join(',') },
    })
    return { feed: true }
  } catch (err) {
    if (!(err instanceof MessengerApiError) || err.status < 400 || err.status >= 500) throw err
    logMetaWarning('messenger', 'subscribing to feed refused, subscribing the inbox only', err)
    await graph(`${pageId}/subscribed_apps`, pageToken, {
      method: 'POST',
      query: { subscribed_fields: MESSENGER_INBOX_FIELDS.join(',') },
    })
    return { feed: false }
  }
}

/** Stops this app's webhooks for the Page. Best-effort (a revoked token can't). */
export async function unsubscribeMessengerPage(pageId: string, pageToken: string): Promise<boolean> {
  try {
    await graph(`${pageId}/subscribed_apps`, pageToken, { method: 'DELETE' })
    return true
  } catch (err) {
    logMetaWarning('messenger', 'page unsubscribe failed', err)
    return false
  }
}

export interface MessengerUserProfile {
  name: string | null
  profilePic: string | null
}

/** The customer's name and photo (Page-scoped id). Null when Meta doesn't share it. */
export async function fetchMessengerUser(pageToken: string, psid: string): Promise<MessengerUserProfile | null> {
  try {
    const json = await graph(psid, pageToken, { query: { fields: 'first_name,last_name,profile_pic' } })
    const name = [json.first_name, json.last_name].filter((v) => typeof v === 'string' && v.trim()).join(' ')
    return { name: name || null, profilePic: (json.profile_pic as string) || null }
  } catch (err) {
    logMetaWarning('messenger', 'user profile lookup failed', err)
    return null
  }
}

export type MessengerAttachmentType = 'image' | 'video' | 'audio' | 'file'

export type MessengerOutbound =
  | { kind: 'text'; text: string; quickReplies?: { title: string; payload: string }[] }
  | { kind: 'attachment'; type: MessengerAttachmentType; url: string }

/** The Send API body. Pure. */
export function messengerSendBody(
  psid: string,
  message: MessengerOutbound,
  window?: MessagingWindow,
): Record<string, unknown> {
  // Automated replies always answer a message that just arrived (RESPONSE);
  // a person's reply from the inbox can be HUMAN_AGENT.
  const typing = window ? humanReplyFields(window) : { messaging_type: 'RESPONSE' }
  if (message.kind === 'text') {
    return {
      ...typing,
      recipient: { id: psid },
      message: {
        text: message.text,
        ...(message.quickReplies?.length
          ? {
              quick_replies: message.quickReplies.slice(0, 13).map((q) => ({
                content_type: 'text',
                title: q.title.slice(0, 20),
                payload: q.payload,
              })),
            }
          : {}),
      },
    }
  }
  return {
    ...typing,
    recipient: { id: psid },
    message: { attachment: { type: message.type, payload: { url: message.url, is_reusable: true } } },
  }
}

/** Sends one Messenger message from the Page. Returns Meta's `message_id`. */
export async function sendMessengerMessage(
  pageId: string,
  pageToken: string,
  psid: string,
  message: MessengerOutbound,
  window?: MessagingWindow,
): Promise<string> {
  const json = await graph(`${pageId}/messages`, pageToken, {
    method: 'POST',
    body: messengerSendBody(psid, message, window),
  })
  return String(json.message_id ?? '')
}

/** "Seen" or "typing…". Best-effort, never throws. */
export async function sendMessengerSenderAction(
  pageId: string,
  pageToken: string,
  psid: string,
  action: 'mark_seen' | 'typing_on' | 'typing_off',
): Promise<void> {
  try {
    await graph(`${pageId}/messages`, pageToken, {
      method: 'POST',
      body: { recipient: { id: psid }, sender_action: action },
    })
  } catch (err) {
    logMetaWarning('messenger', `${action} failed`, err)
  }
}

// ------------------------------------------------------------
// Page comments (module `facebook_comments`, migration 086)
// ------------------------------------------------------------

/** The one private reply to a comment: text, optionally with a postback button. */
export interface FacebookPrivateReply {
  text: string
  button?: { title: string; payload: string } | null
}

/**
 * The private reply's Send API body. Pure. Meta's Messenger "Private
 * Replies" doc: `recipient: { comment_id }`, one message; its own example
 * is a button template, so the button goes as a postback button (640
 * characters of text, 20 of button title).
 */
export function facebookPrivateReplyBody(commentId: string, reply: FacebookPrivateReply): Record<string, unknown> {
  const message = reply.button
    ? {
        attachment: {
          type: 'template',
          payload: {
            template_type: 'button',
            text: reply.text.slice(0, 640),
            buttons: [{ type: 'postback', title: reply.button.title.slice(0, 20), payload: reply.button.payload }],
          },
        },
      }
    : { text: reply.text.slice(0, 2000) }
  return { recipient: { comment_id: commentId }, message }
}

/**
 * Sends the private reply to a Page comment (`POST /{page-id}/messages`
 * with the Page token, permission pages_messaging). Returns the message id
 * and the commenter's PSID, which opens the Messenger conversation.
 */
export async function sendFacebookPrivateReply(
  pageId: string,
  pageToken: string,
  commentId: string,
  reply: FacebookPrivateReply,
): Promise<{ mid: string; recipientId: string | null }> {
  const json = await graph(`${pageId}/messages`, pageToken, {
    method: 'POST',
    body: facebookPrivateReplyBody(commentId, reply),
  })
  return {
    mid: String(json.message_id ?? ''),
    recipientId: json.recipient_id != null ? String(json.recipient_id) : null,
  }
}

/** Public reply under a comment (`POST /{comment-id}/comments`, pages_manage_engagement). Returns its id. */
export async function replyToFacebookComment(pageToken: string, commentId: string, message: string): Promise<string> {
  const json = await graph(`${commentId}/comments`, pageToken, { method: 'POST', body: { message } })
  return String(json.id ?? '')
}

export interface FacebookPost {
  id: string
  message: string | null
  pictureUrl: string | null
  permalink: string | null
  createdAt: string | null
}

const POST_FIELDS = 'id,message,full_picture,permalink_url,created_time'

function toPost(p: Record<string, unknown>): FacebookPost {
  return {
    id: String(p.id),
    message: (p.message as string) || null,
    pictureUrl: (p.full_picture as string) || null,
    permalink: (p.permalink_url as string) || null,
    createdAt: (p.created_time as string) || null,
  }
}

/** The Page's latest posts (`GET /{page-id}/posts`, pages_read_engagement). */
export async function listFacebookPagePosts(pageId: string, pageToken: string, max = 100): Promise<FacebookPost[]> {
  const out: FacebookPost[] = []
  let after: string | null = null
  for (let i = 0; i < 4 && out.length < max; i++) {
    const query: Record<string, string> = { fields: POST_FIELDS, limit: '50' }
    if (after) query.after = after
    const json = await graph(`${pageId}/posts`, pageToken, { query })
    const data = (json.data as Record<string, unknown>[] | undefined) ?? []
    for (const p of data) if (p.id) out.push(toPost(p))
    const paging = json.paging as { cursors?: { after?: string }; next?: string } | undefined
    after = paging?.next ? (paging.cursors?.after ?? null) : null
    if (!after || data.length === 0) break
  }
  return out.slice(0, max)
}

/** One post, the first time a comment on it arrives. Null when Meta doesn't share it. */
export async function fetchFacebookPost(pageToken: string, postId: string): Promise<FacebookPost | null> {
  try {
    const json = await graph(postId, pageToken, { query: { fields: POST_FIELDS } })
    return json.id ? toPost(json) : null
  } catch (err) {
    logMetaWarning('messenger', 'post lookup failed', err)
    return null
  }
}

/** Meta's "outside the allowed window" for Messenger and Instagram. */
export function isMessengerWindowError(err: unknown): boolean {
  const e = err as { code?: number; subcode?: number; message?: string }
  return (
    e?.subcode === 2018278 ||
    e?.subcode === 2534022 ||
    e?.code === 10 ||
    /outside of allowed window|outside the allowed window/i.test(e?.message ?? '')
  )
}
