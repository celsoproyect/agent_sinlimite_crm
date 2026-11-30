import type { SupabaseClient } from '@supabase/supabase-js'
import { accountModuleEnabled } from '@/lib/modules-server'
import { addContactTagAndDispatch } from '@/lib/contacts/tag-events'
import { runAutomationById } from '@/lib/automations/engine'
import { notifyOwner } from '@/lib/telegram/send'
import { withoutSupportVisitors } from '@/lib/support/sessions'
import {
  fetchInstagramMedia,
  fetchInstagramUser,
  hideInstagramComment,
  instagramMediaReadable,
  listInstagramMedia,
  replyToInstagramComment,
  sendInstagramPrivateReply,
  type InstagramMedia,
} from './api'
import { loadInstagramConnection } from './connection'
import { classifyComment, type CommentVerdict } from './comment-ai'
import { loadPostOffer } from './offers'
import { DEFAULT_FOLLOW_GATE_TEXT, loadInstagramSettings, type InstagramSettings } from './settings'
import type { InstagramConnection } from './connection'
import { isMissingTable } from './connection'
import { findOrCreateContact, findOrCreateConversation, saveSource } from './contacts'
import { toInstagramText } from './format'
import {
  normalizeRule,
  pickPublicReply,
  pickRule,
  ruleButtonPayload,
  rulesForChannel,
  ruleContentText,
  threadReplyText,
  type KeywordRule,
} from './keywords'
import { instagramEngineSendChoices, instagramEngineSendMedia, instagramEngineSendText, rememberSentMid } from './send'
import type { InstagramComment } from './webhook'
import { safeErrorSummary } from '@/lib/meta/log'
import { checkRateLimit } from '@/lib/rate-limit'
import {
  canStillReplyPrivately,
  EXPIRED_PRIVATE_REPLY_ERROR,
  isMetaRefusal,
  PRIVATE_REPLY_WINDOW_MS,
} from '@/lib/comments/private-reply'

// ============================================================
// Instagram comments (phase 2, migration 079, feature module
// `instagram_comments`). A comment that fires a keyword rule gets the
// rule's public reply and its one private DM; every comment is logged in
// `instagram_comments` with what happened. The DM opens a conversation
// in the inbox, so the customer's answer reaches the AI agent like any
// Instagram DM.
//
// Phase 3 (module `instagram_ai_comments`, migration 082): a comment no
// rule caught goes to the AI (comment-ai.ts), which classifies it and
// answers per the owner's actions for that category.
// Phase 5: every private reply counts against the hourly DM limit
// (`dm_sent_at`); over it the DM waits as `queued` and the scheduler
// (`drainInstagramDmQueue`) sends it when there is room again.
// ============================================================

/** Opening text when a rule has a button but no opening of its own. */
export const DEFAULT_DM_OPENING = '¡Hola! 👋 Gracias por tu comentario. Toca el botón y te envío la información por aquí.'
/** Button of a "follow first" rule that has no label of its own. */
export const DEFAULT_FOLLOW_BUTTON = 'Ya te sigo ✅'
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
/** Columns migration 082 adds to the comment log. */
const LOG_082_COLUMNS = ['ai_category', 'ai_private_reply', 'dm_sent_at', 'source']

export interface PostRow {
  media_id: string
  caption: string | null
  media_type: string | null
  media_product_type: string | null
  permalink: string | null
  media_url: string | null
  thumbnail_url: string | null
  posted_at: string | null
}

function postRow(accountId: string, m: InstagramMedia, now: string) {
  return {
    account_id: accountId,
    media_id: m.id,
    caption: m.caption,
    media_type: m.mediaType,
    media_product_type: m.mediaProductType,
    permalink: m.permalink,
    media_url: m.mediaUrl,
    thumbnail_url: m.thumbnailUrl,
    posted_at: m.timestamp,
    synced_at: now,
  }
}

/** Pulls the latest posts and reels into `instagram_posts`. Returns how many. */
export async function syncInstagramPosts(db: SupabaseClient, conn: InstagramConnection): Promise<number> {
  const media = await listInstagramMedia(conn.accessToken)
  if (media.length > 0) {
    const now = new Date().toISOString()
    const { error } = await db
      .from('instagram_posts')
      .upsert(media.map((m) => postRow(conn.accountId, m, now)), { onConflict: 'account_id,media_id' })
    if (error) throw new Error(error.message)
  }
  await pruneForeignInstagramPosts(db, conn, new Set(media.map((m) => m.id)))
  return media.length
}

/** At most this many saved posts are re-checked with Meta per sync. */
const PRUNE_CHECKS_PER_SYNC = 60

/**
 * Drops saved Instagram posts the connected account can't read: they belong
 * to an account connected before (rows carry no IG id, and switches made
 * before `purgeBeforeSwitchingAccount` left them behind) or were deleted on
 * Instagram. Their comment log rows go with them. A post Meta doesn't
 * clearly refuse (network, 5xx, rate limit) is kept. Facebook rows are
 * never touched. Best-effort: a failure only logs.
 */
export async function pruneForeignInstagramPosts(
  db: SupabaseClient,
  conn: InstagramConnection,
  listed: Set<string>,
): Promise<string[]> {
  try {
    // `*` so it works before migration 086 adds `channel`.
    const { data, error } = await db.from('instagram_posts').select('*').eq('account_id', conn.accountId)
    if (error) throw error
    const candidates = ((data ?? []) as Record<string, unknown>[])
      .filter((p) => (p.channel ?? 'instagram') === 'instagram')
      .map((p) => String(p.media_id))
      .filter((id) => !listed.has(id))
      .slice(0, PRUNE_CHECKS_PER_SYNC)
    const foreign: string[] = []
    for (const id of candidates) {
      if ((await instagramMediaReadable(conn.accessToken, id)) === false) foreign.push(id)
    }
    if (foreign.length === 0) return []
    const comments = await db.from('instagram_comments').delete().eq('account_id', conn.accountId).in('media_id', foreign)
    if (comments.error && !isMissingTable(comments.error)) throw comments.error
    const posts = await db.from('instagram_posts').delete().eq('account_id', conn.accountId).in('media_id', foreign)
    if (posts.error) throw posts.error
    return foreign
  } catch (err) {
    console.error('[instagram] pruning posts of other accounts failed:', safeErrorSummary(err))
    return []
  }
}

/** The post a comment is on, fetched and saved the first time it's seen. */
async function ensurePost(db: SupabaseClient, conn: InstagramConnection, mediaId: string): Promise<PostRow | null> {
  const { data } = await db
    .from('instagram_posts')
    .select('media_id, caption, media_type, media_product_type, permalink, media_url, thumbnail_url, posted_at')
    .eq('account_id', conn.accountId)
    .eq('media_id', mediaId)
    .maybeSingle()
  if (data) return data as PostRow
  const media = await fetchInstagramMedia(conn.accessToken, mediaId)
  if (!media) return null
  const row = postRow(conn.accountId, media, new Date().toISOString())
  await db.from('instagram_posts').upsert(row, { onConflict: 'account_id,media_id' })
  return row
}

export async function loadKeywordRules(db: SupabaseClient, accountId: string): Promise<KeywordRule[]> {
  // `*` so the rules keep working before migration 080 adds its columns.
  const { data, error } = await db.from('instagram_keyword_rules').select('*').eq('account_id', accountId)
  if (error) {
    if (!isMissingTable(error)) console.error('[instagram] loading keyword rules failed:', safeErrorSummary(error))
    return []
  }
  return ((data ?? []) as Record<string, unknown>[]).map(normalizeRule)
}

async function updateComment(db: SupabaseClient, id: string, patch: Record<string, unknown>): Promise<void> {
  const write = (p: Record<string, unknown>) =>
    db.from('instagram_comments').update({ ...p, updated_at: new Date().toISOString() }).eq('id', id)
  let { error } = await write(patch)
  // Before migration 082 its columns don't exist: save the rest.
  if (error && (error.code === 'PGRST204' || error.code === '42703')) {
    const older = Object.fromEntries(Object.entries(patch).filter(([k]) => !LOG_082_COLUMNS.includes(k)))
    ;({ error } = await write(older))
  }
  if (error) console.error('[instagram] updating the comment log failed:', safeErrorSummary(error))
}

/**
 * Private replies still allowed this hour (phase 5). Before migration 082
 * there is no `dm_sent_at`, so there is no queue either.
 */
export async function dmBudgetLeft(db: SupabaseClient, accountId: string, hourlyLimit: number, now: number = Date.now()): Promise<number> {
  const { count, error } = await db
    .from('instagram_comments')
    .select('id', { count: 'exact', head: true })
    .eq('account_id', accountId)
    .gte('dm_sent_at', new Date(now - HOUR_MS).toISOString())
  if (error) return Number.POSITIVE_INFINITY
  return remainingDms(hourlyLimit, count ?? 0)
}

/** Pure: how many DMs fit this hour. */
export function remainingDms(hourlyLimit: number, sentLastHour: number): number {
  return Math.max(0, hourlyLimit - sentLastHour)
}

/** Every comment of one webhook entry. */
export async function processInstagramComments(
  db: SupabaseClient,
  conn: InstagramConnection,
  comments: InstagramComment[],
): Promise<void> {
  if (comments.length === 0) return
  if (!(await accountModuleEnabled(db, conn.accountId, 'instagram_comments'))) return
  const settings = await loadInstagramSettings(db, conn.accountId)
  const aiOn = settings.ai_comments.enabled && (await accountModuleEnabled(db, conn.accountId, 'instagram_ai_comments'))
  const offersOn = await accountModuleEnabled(db, conn.accountId, 'instagram_offers')
  for (const comment of comments) {
    try {
      await processComment(db, conn, comment, { settings, aiOn, offersOn })
    } catch (err) {
      console.error('[instagram] comment failed:', comment.commentId, safeErrorSummary(err))
    }
  }
}

interface CommentRunCtx {
  settings: InstagramSettings
  aiOn: boolean
  offersOn: boolean
}

async function processComment(
  db: SupabaseClient,
  conn: InstagramConnection,
  comment: InstagramComment,
  ctx: CommentRunCtx,
): Promise<void> {
  // Claim the comment: a redelivered webhook conflicts here and stops.
  const { data: claimed, error: claimErr } = await db
    .from('instagram_comments')
    .insert({
      account_id: conn.accountId,
      comment_id: comment.commentId,
      media_id: comment.mediaId,
      parent_id: comment.parentId,
      igsid: comment.igsid,
      username: comment.username,
      text: comment.text,
    })
    .select('id')
    .single()
  if (claimErr) {
    if (claimErr.code !== '23505' && !isMissingTable(claimErr)) console.error('[instagram] logging the comment failed:', claimErr)
    return
  }
  const logId = claimed.id as string

  const post = comment.mediaId ? await ensurePost(db, conn, comment.mediaId).catch(() => null) : null
  // Only the rules that answer on Instagram (086 adds Facebook Page rules).
  const rules = rulesForChannel(await loadKeywordRules(db, conn.accountId), 'instagram')
  const hit = pickRule(rules, { mediaId: comment.mediaId, text: comment.text })
  const sourcePatch = comment.source === 'live' ? { source: 'live' } : {}
  if (!hit) {
    const aiPatch = ctx.aiOn ? await answerWithAi(db, conn, comment, post, ctx) : null
    await updateComment(db, logId, { ...sourcePatch, ...(aiPatch ?? { status: 'no_match' }) })
    return
  }
  const { rule, keyword } = hit
  const patch: Record<string, unknown> = { ...sourcePatch, rule_id: rule.id, status: 'replied' }

  // 1. Public reply under the comment (rotating versions).
  const publicText = pickPublicReply(rule.public_replies, comment.username)
  if (publicText) {
    try {
      const sentText = threadReplyText(publicText, comment.username, comment.parentId)
      patch.public_reply_id = await replyToInstagramComment(conn.accessToken, comment.commentId, sentText)
      patch.public_reply_text = sentText
    } catch (err) {
      patch.dm_error = `Respuesta pública: ${err instanceof Error ? err.message : String(err)}`
    }
  }

  // 2. The private DM, once per person per rule unless the rule allows repeats.
  if (!canStillReplyPrivately(comment.createdAt)) {
    // Meta's 7 days (e.g. a webhook redelivered very late): no DM at all.
    patch.dm_status = 'expired'
    patch.dm_error = EXPIRED_PRIVATE_REPLY_ERROR
  } else if (rule.once_per_user && (await alreadyMessaged(db, conn.accountId, rule.id, comment.igsid, logId))) {
    patch.dm_status = 'repeat'
  } else if ((await dmBudgetLeft(db, conn.accountId, ctx.settings.dm_hourly_limit)) <= 0) {
    // Over the hourly DM limit: the queue sends it later (phase 5).
    patch.dm_status = 'queued'
  } else {
    const dm = await sendRuleDm(db, conn, rule, {
      commentId: comment.commentId,
      igsid: comment.igsid,
      username: comment.username,
      post,
      keyword,
    })
    Object.assign(patch, dm)
  }
  await updateComment(db, logId, patch)
}

/** Comments the AI may classify per account per hour (env INSTAGRAM_AI_COMMENTS_PER_HOUR, 0 = no cap). */
export const AI_COMMENTS_PER_HOUR = 120
/** Comments of one person the AI may classify per day (env INSTAGRAM_AI_COMMENTS_PER_USER_DAY, 0 = no cap). */
export const AI_COMMENTS_PER_USER_DAY = 5

/** Pure: the cap from env, the default, or null when switched off. */
export function aiCommentCap(raw: string | undefined, fallback: number): number | null {
  const v = raw?.trim().toLowerCase()
  if (!v) return fallback
  if (v === '0' || v === 'off' || v === 'false') return null
  const n = Number(v)
  return Number.isInteger(n) && n > 0 ? n : fallback
}

/**
 * Whether the AI may classify one more comment: every comment costs a
 * model call, so a flood of comments (or one person commenting over and
 * over) must not drain the account's monthly AI cap. Counted from the
 * log (rows the AI classified, survives restarts) AND an in-memory
 * counter of attempts (also catches calls whose answer was unusable).
 * Over either cap the AI is skipped; keyword rules still ran before this.
 */
async function aiCommentBudgetOk(db: SupabaseClient, accountId: string, igsid: string | null | undefined): Promise<boolean> {
  const perHour = aiCommentCap(process.env.INSTAGRAM_AI_COMMENTS_PER_HOUR, AI_COMMENTS_PER_HOUR)
  const perUser = aiCommentCap(process.env.INSTAGRAM_AI_COMMENTS_PER_USER_DAY, AI_COMMENTS_PER_USER_DAY)
  const now = Date.now()
  const classified = (since: number, who?: string) => {
    let q = db
      .from('instagram_comments')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
      .not('ai_category', 'is', null)
      .gte('created_at', new Date(since).toISOString())
    if (who) q = q.eq('igsid', who)
    return q
  }
  if (perHour !== null) {
    const { count, error } = await classified(now - HOUR_MS)
    if (!error && (count ?? 0) >= perHour) {
      console.warn(`[instagram] AI comment cap reached for account ${accountId} (${perHour}/hour) — AI skipped.`)
      return false
    }
  }
  if (perUser !== null && igsid) {
    const { count, error } = await classified(now - DAY_MS, igsid)
    if (!error && (count ?? 0) >= perUser) return false
  }
  if (perHour !== null && !checkRateLimit(`ig-ai-comments:${accountId}`, { limit: perHour, windowMs: HOUR_MS }).success) {
    console.warn(`[instagram] AI comment cap reached for account ${accountId} (${perHour}/hour) — AI skipped.`)
    return false
  }
  if (perUser !== null && igsid) {
    const user = checkRateLimit(`ig-ai-comments:${accountId}:${igsid}`, { limit: perUser, windowMs: DAY_MS })
    if (!user.success) return false
  }
  return true
}

/** Whether a post lets the AI answer its comments (082; true before it). */
async function postAllowsAi(db: SupabaseClient, accountId: string, mediaId: string | null): Promise<boolean> {
  if (!mediaId) return true
  const { data, error } = await db
    .from('instagram_posts')
    .select('ai_comments_enabled')
    .eq('account_id', accountId)
    .eq('media_id', mediaId)
    .maybeSingle()
  if (error || !data) return true
  return (data as { ai_comments_enabled?: boolean }).ai_comments_enabled !== false
}

/**
 * Phase 3: a comment no rule caught. The AI classifies it and the
 * category's actions run. Returns the comment-log fields, or null when
 * the AI didn't answer (off for the post, paused, unreadable reply).
 */
async function answerWithAi(
  db: SupabaseClient,
  conn: InstagramConnection,
  comment: InstagramComment,
  post: PostRow | null,
  ctx: CommentRunCtx,
): Promise<Record<string, unknown> | null> {
  if (!comment.text.trim()) return null
  if (!(await postAllowsAi(db, conn.accountId, comment.mediaId))) return null
  if (!(await aiCommentBudgetOk(db, conn.accountId, comment.igsid))) return null
  const offer = ctx.offersOn && comment.mediaId ? await loadPostOffer(db, conn.accountId, comment.mediaId).catch(() => null) : null
  const verdict = await classifyComment(db, {
    accountId: conn.accountId,
    text: comment.text,
    username: comment.username,
    ownerInstructions: ctx.settings.ai_comments.instructions,
    post: post ? { caption: post.caption, offer: offer?.offer ?? null } : null,
  })
  if (!verdict) return null
  const action = ctx.settings.ai_comments.actions[verdict.category]
  const patch: Record<string, unknown> = { status: 'replied', ai_category: verdict.category }
  let didSomething = false

  if (action.hide) {
    try {
      await hideInstagramComment(conn.accessToken, comment.commentId, true)
      patch.dm_status = 'hidden'
      didSomething = true
    } catch (err) {
      patch.dm_error = `Ocultar: ${err instanceof Error ? err.message : String(err)}`
    }
  }
  if (action.public && verdict.publicReply && !action.hide) {
    try {
      const sentText = threadReplyText(verdict.publicReply, comment.username, comment.parentId)
      patch.public_reply_id = await replyToInstagramComment(conn.accessToken, comment.commentId, sentText)
      patch.public_reply_text = sentText
      didSomething = true
    } catch (err) {
      patch.dm_error = `Respuesta pública: ${err instanceof Error ? err.message : String(err)}`
    }
  }
  if (action.dm && verdict.privateReply && !action.hide) {
    patch.ai_private_reply = verdict.privateReply
    if ((await dmBudgetLeft(db, conn.accountId, ctx.settings.dm_hourly_limit)) <= 0) {
      patch.dm_status = 'queued'
    } else {
      Object.assign(
        patch,
        await sendAiDm(db, conn, verdict.privateReply, {
          commentId: comment.commentId,
          igsid: comment.igsid,
          username: comment.username,
          post,
        }),
      )
    }
    didSomething = true
  }
  if (action.notify) {
    await notifyTeamOfComment(db, conn.accountId, comment, verdict, post).catch((err) =>
      console.error('[instagram] comment alert failed:', safeErrorSummary(err)),
    )
    didSomething = true
  }
  if (!didSomething) patch.status = 'no_match'
  return patch
}

const CATEGORY_LABEL: Record<string, string> = {
  question: 'Pregunta',
  interest: 'Interés de compra',
  praise: 'Elogio',
  complaint: 'Queja',
  spam: 'Spam',
  other: 'Otro',
}

/** In-app + Telegram alert to the owners/admins (a complaint, by default). */
async function notifyTeamOfComment(
  db: SupabaseClient,
  accountId: string,
  comment: InstagramComment,
  verdict: CommentVerdict,
  post: PostRow | null,
): Promise<void> {
  const who = comment.username ? `@${comment.username}` : 'Alguien'
  const label = CATEGORY_LABEL[verdict.category] ?? verdict.category
  const title = `${label} en Instagram: ${who}`
  const body = `«${comment.text.slice(0, 300)}»${post?.caption ? `\nEn: ${post.caption.slice(0, 80)}` : ''}`
  await notifyOwner(db, accountId, `📸 ${title}\n${body}${post?.permalink ? `\n${post.permalink}` : ''}`)
  const { data: rows, error } = await db
    .from('profiles')
    .select('user_id')
    .eq('account_id', accountId)
    .in('account_role', ['owner', 'admin'])
  if (error || !rows?.length) return
  const admins = await withoutSupportVisitors(db, accountId, rows as { user_id: string }[])
  if (!admins.length) return
  const row = (type: string) => admins.map((a) => ({ account_id: accountId, user_id: a.user_id, type, title, body }))
  const { error: insertErr } = await db.from('notifications').insert(row('instagram_comment'))
  // 23514: migration 082 (which allows this type) hasn't run yet.
  if (insertErr?.code === '23514') await db.from('notifications').insert(row('handoff_requested'))
  else if (insertErr) console.error('[instagram] comment notification insert failed:', insertErr)
}

/** Saves a private reply in the inbox, opening the conversation. */
async function openConversationWithDm(
  db: SupabaseClient,
  conn: InstagramConnection,
  args: {
    igsid: string
    username: string | null
    post: PostRow | null
    keyword: string | null
    mid: string
    text: string
    button: { title: string; payload: string } | null
    aiGenerated: boolean
  },
): Promise<{ contactId: string; conversationId: string | null } | null> {
  const contactOutcome = await findOrCreateContact(db, conn, args.igsid, args.username)
  if (!contactOutcome) return null
  const contactId = contactOutcome.contact.id
  const convResult = await findOrCreateConversation(db, conn, contactId)
  const conversationId = convResult?.conversation.id ?? null
  if (conversationId) {
    await saveSource(db, conversationId, {
      type: 'comment',
      id: args.post?.media_id ?? null,
      url: args.post?.permalink ?? null,
      title: args.post?.caption ? args.post.caption.slice(0, 200) : null,
      ref: args.keyword,
      at: new Date().toISOString(),
    })
    const now = new Date().toISOString()
    await db.from('messages').insert({
      conversation_id: conversationId,
      sender_type: 'bot',
      status: 'sent',
      content_type: args.button ? 'interactive' : 'text',
      content_text: args.text,
      message_id: args.mid || null,
      ai_generated: args.aiGenerated,
      ...(args.button
        ? { interactive_payload: { kind: 'buttons', body: args.text, buttons: [{ id: args.button.payload, title: args.button.title }] } }
        : {}),
    })
    await db
      .from('conversations')
      .update({ last_message_text: args.text, last_message_at: now, updated_at: now })
      .eq('id', conversationId)
  }
  return { contactId, conversationId }
}

/** The AI's private reply to a comment (phase 3). */
async function sendAiDm(
  db: SupabaseClient,
  conn: InstagramConnection,
  text: string,
  ctx: { commentId: string; igsid: string; username: string | null; post: PostRow | null },
): Promise<Record<string, unknown>> {
  const body = toInstagramText(text).slice(0, 1000)
  let result: { mid: string; recipientId: string | null }
  try {
    result = await sendInstagramPrivateReply(conn.accessToken, ctx.commentId, { kind: 'text', text: body })
  } catch (err) {
    return { dm_status: 'failed', dm_error: err instanceof Error ? err.message : String(err) }
  }
  rememberSentMid(result.mid)
  const opened = await openConversationWithDm(db, conn, {
    igsid: result.recipientId || ctx.igsid,
    username: ctx.username,
    post: ctx.post,
    keyword: null,
    mid: result.mid,
    text: body,
    button: null,
    aiGenerated: true,
  })
  return {
    dm_status: 'sent',
    dm_sent_at: new Date().toISOString(),
    ...(opened ? { contact_id: opened.contactId, conversation_id: opened.conversationId } : {}),
  }
}

async function alreadyMessaged(
  db: SupabaseClient,
  accountId: string,
  ruleId: string,
  igsid: string,
  exceptId: string,
): Promise<boolean> {
  const { data } = await db
    .from('instagram_comments')
    .select('id')
    .eq('account_id', accountId)
    .eq('rule_id', ruleId)
    .eq('igsid', igsid)
    .in('dm_status', ['sent', 'awaiting_tap', 'delivered'])
    .neq('id', exceptId)
    .limit(1)
  return (data?.length ?? 0) > 0
}

/** What a rule's DM looks like as the comment's private reply. */
export function privateReplyFor(
  rule: Pick<KeywordRule, 'id' | 'dm_opening' | 'dm_button_label' | 'dm_text' | 'dm_link_url' | 'catalog_item_id'> &
    Partial<Pick<KeywordRule, 'require_follow'>>,
): { text: string; button: { title: string; payload: string } | null } | null {
  // "Follow me to get it" can only be checked once they tap: it always has a button.
  const button = rule.dm_button_label?.trim() || (rule.require_follow ? DEFAULT_FOLLOW_BUTTON : '')
  if (button) {
    return {
      text: rule.dm_opening?.trim() || DEFAULT_DM_OPENING,
      button: { title: button, payload: ruleButtonPayload(rule.id) },
    }
  }
  const content = ruleContentText(rule)
  return content ? { text: content, button: null } : null
}

/**
 * Sends the rule's private reply and opens the conversation in the inbox.
 * Returns the comment-log fields to save.
 */
async function sendRuleDm(
  db: SupabaseClient,
  conn: InstagramConnection,
  rule: KeywordRule,
  ctx: { commentId: string; igsid: string; username: string | null; post: PostRow | null; keyword: string | null },
): Promise<Record<string, unknown>> {
  const reply = privateReplyFor(rule)
  if (!reply) return {}

  let sentText = toInstagramText(reply.text)
  let status: 'sent' | 'awaiting_tap' = reply.button ? 'awaiting_tap' : 'sent'
  let result: { mid: string; recipientId: string | null }
  try {
    result = await sendInstagramPrivateReply(conn.accessToken, ctx.commentId, {
      kind: 'text',
      text: sentText.slice(0, 1000),
      quickReplies: reply.button ? [reply.button] : undefined,
    })
  } catch (err) {
    // A button that Meta refuses: send the content itself instead. Only
    // when Meta answered with a refusal (4xx), so nothing reached the
    // person and this is still the one private reply. A timeout or a
    // network error may have delivered the first one: no second message.
    const content = toInstagramText(ruleContentText(rule))
    if (!reply.button || !content || !isMetaRefusal(err)) return { dm_status: 'failed', dm_error: err instanceof Error ? err.message : String(err) }
    try {
      result = await sendInstagramPrivateReply(conn.accessToken, ctx.commentId, { kind: 'text', text: content.slice(0, 1000) })
      sentText = content
      status = 'sent'
    } catch (err2) {
      return { dm_status: 'failed', dm_error: err2 instanceof Error ? err2.message : String(err2) }
    }
  }
  rememberSentMid(result.mid)

  // The conversation in the inbox, with where it came from.
  const opened = await openConversationWithDm(db, conn, {
    igsid: result.recipientId || ctx.igsid,
    username: ctx.username,
    post: ctx.post,
    keyword: ctx.keyword,
    mid: result.mid,
    text: sentText,
    button: reply.button && status === 'awaiting_tap' ? reply.button : null,
    aiGenerated: false,
  })
  const sentAt = new Date().toISOString()
  if (!opened) return { dm_status: status, dm_sent_at: sentAt }
  const { contactId, conversationId } = opened

  if (rule.tag_id) {
    await addContactTagAndDispatch({
      db,
      accountId: conn.accountId,
      contactId,
      tagId: rule.tag_id,
      context: conversationId ? { conversation_id: conversationId } : {},
    }).catch((err) => console.error('[instagram] tagging the commenter failed:', safeErrorSummary(err)))
  }

  return { dm_status: status, dm_sent_at: sentAt, contact_id: contactId, conversation_id: conversationId }
}

/**
 * The customer tapped a rule's button (or answered its opening message):
 * the window is open, so the content goes now — the catalog item first,
 * then the text and link. Returns true when something was delivered.
 */
export async function deliverPendingRuleContent(
  db: SupabaseClient,
  args: {
    accountId: string
    igsid: string
    contactId: string
    conversationId: string
    tappedRuleId: string | null
    /** For the follow gate (082); without it the content always goes. */
    accessToken?: string
    followGateText?: string
  },
): Promise<boolean> {
  // `*` (not `channel`) so this keeps working before migration 086; a
  // Facebook Page comment's pending button is delivered on Messenger.
  let query = db
    .from('instagram_comments')
    .select('*')
    .eq('account_id', args.accountId)
    .eq('igsid', args.igsid)
    .eq('dm_status', 'awaiting_tap')
    .gte('created_at', new Date(Date.now() - PRIVATE_REPLY_WINDOW_MS).toISOString())
    .order('created_at', { ascending: false })
    .limit(5)
  if (args.tappedRuleId) query = query.eq('rule_id', args.tappedRuleId)
  const { data: pendingRows, error } = await query
  if (error) {
    if (!isMissingTable(error)) console.error('[instagram] pending rule lookup failed:', safeErrorSummary(error))
    return false
  }
  const pending = ((pendingRows ?? []) as { id: string; rule_id: string | null; channel?: string | null }[]).find(
    (r) => (r.channel ?? 'instagram') === 'instagram',
  )
  const ruleId = args.tappedRuleId ?? pending?.rule_id ?? null
  if (!ruleId) return false

  const { data: ruleRow } = await db
    .from('instagram_keyword_rules')
    .select('*')
    .eq('id', ruleId)
    .eq('account_id', args.accountId)
    .maybeSingle()
  const rule = ruleRow ? normalizeRule(ruleRow as Record<string, unknown>) : null
  // A Facebook-only rule (086) is never delivered on Instagram.
  if (!rule || !rule.channels.includes('instagram')) return false

  const base = { accountId: args.accountId, conversationId: args.conversationId, contactId: args.contactId }
  // "Follow me to get it" (082): not a follower yet → ask again, same button.
  if (rule.require_follow && args.accessToken) {
    const gated = await followGate(args.accessToken, args.igsid, rule, base, args.followGateText)
    if (gated) return true
  }

  // Claim it before sending, so a double tap delivers once.
  if (pending) {
    const { data: claimed } = await db
      .from('instagram_comments')
      .update({ dm_status: 'delivered', updated_at: new Date().toISOString() })
      .eq('id', pending.id)
      .eq('dm_status', 'awaiting_tap')
      .select('id')
    if (!claimed?.length) return true
  }

  await deliverRuleContent(db, rule, base)
  return true
}

/**
 * When a rule asks to follow first and the customer doesn't: sends the
 * follow text with the same button and returns true (the content waits).
 * Unknown (Meta didn't say) → false, the content goes.
 */
export async function followGate(
  accessToken: string,
  igsid: string,
  rule: KeywordRule,
  base: { accountId: string; conversationId: string; contactId: string },
  gateText?: string,
): Promise<boolean> {
  const profile = await fetchInstagramUser(accessToken, igsid)
  if (profile?.followsBusiness !== false) return false
  const title = rule.dm_button_label?.trim() || DEFAULT_FOLLOW_BUTTON
  const button = { id: ruleButtonPayload(rule.id), title }
  const bodyText = gateText?.trim() || DEFAULT_FOLLOW_GATE_TEXT
  await instagramEngineSendChoices({
    ...base,
    bodyText,
    buttons: [button],
    payload: { kind: 'buttons', body: bodyText, buttons: [button] },
  }).catch((err) => console.error('[instagram] sending the follow request failed:', safeErrorSummary(err)))
  return true
}

type RuleBase = { accountId: string; conversationId: string; contactId: string }

/** How a rule's content reaches the person: Instagram DMs or Messenger (086). */
export interface RuleSenders {
  label: string
  text: (args: RuleBase & { text: string }) => Promise<unknown>
  media: (args: RuleBase & { kind: 'image' | 'document'; link: string; caption?: string }) => Promise<unknown>
}

const INSTAGRAM_SENDERS: RuleSenders = {
  label: 'instagram',
  text: instagramEngineSendText,
  media: instagramEngineSendMedia,
}

/**
 * A rule's content in an open conversation: the catalog item, the file,
 * the text and link, then the automation it starts.
 */
export async function deliverRuleContent(
  db: SupabaseClient,
  rule: KeywordRule,
  base: RuleBase,
  senders: RuleSenders = INSTAGRAM_SENDERS,
): Promise<void> {
  const tag = `[${senders.label}]`
  if (rule.catalog_item_id) {
    const { data: item } = await db
      .from('ai_attachments')
      .select('name, kind, media_url')
      .eq('id', rule.catalog_item_id)
      .eq('account_id', base.accountId)
      .maybeSingle()
    if (item?.media_url) {
      await senders.media({
        ...base,
        kind: item.kind === 'document' ? 'document' : 'image',
        link: item.media_url as string,
        caption: (item.name as string) || undefined,
      }).catch((err) => console.error(`${tag} sending the rule catalog item failed:`, safeErrorSummary(err)))
    }
  }
  // The rule's own file (080): a PDF or a picture. Instagram refuses some
  // files; the customer then gets the link to it instead.
  if (rule.dm_media_url) {
    const kind = rule.dm_media_kind ?? 'document'
    await senders.media({ ...base, kind, link: rule.dm_media_url }).catch(async (err) => {
      console.error(`${tag} sending the rule file failed, sending its link:`, safeErrorSummary(err))
      const label = rule.dm_media_name?.trim() || (kind === 'document' ? '📄 Documento' : '🖼️ Imagen')
      await senders.text({ ...base, text: `${label}
${rule.dm_media_url}` }).catch((err2) =>
        console.error(`${tag} sending the rule file link failed:`, err2),
      )
    })
  }
  const text = ruleContentText(rule)
  if (text) {
    await senders.text({ ...base, text }).catch((err) =>
      console.error(`${tag} sending the rule content failed:`, safeErrorSummary(err)),
    )
  }
  // Then the automation the rule starts (e.g. qualify the lead): the
  // window is open now, so its messages can go.
  if (rule.automation_id) {
    await runAutomationById({
      accountId: base.accountId,
      automationId: rule.automation_id,
      contactId: base.contactId,
      context: { conversation_id: base.conversationId, vars: { instagram_rule: rule.name, rule_channel: senders.label } },
    })
  }
}

const QUEUE_BATCH = 500

/**
 * Phase 5: sends the private replies that waited for the hourly limit,
 * oldest first, while each account has room. Queued replies older than
 * Meta's 7 days can't go any more and are marked `expired`. Returns how
 * many were sent. Runs every minute from server-schedulers.ts.
 */
export async function drainInstagramDmQueue(db: SupabaseClient, now: number = Date.now()): Promise<number> {
  const { data, error } = await db
    .from('instagram_comments')
    .select('id, account_id, comment_id, media_id, igsid, username, rule_id, ai_private_reply, created_at')
    .eq('dm_status', 'queued')
    .order('created_at', { ascending: true })
    .limit(QUEUE_BATCH)
  if (error) {
    if (!isMissingTable(error) && error.code !== '42703') console.error('[instagram] loading the DM queue failed:', safeErrorSummary(error))
    return 0
  }
  type Queued = {
    id: string
    account_id: string
    comment_id: string
    media_id: string | null
    igsid: string
    username: string | null
    rule_id: string | null
    ai_private_reply: string | null
    created_at: string
  }
  const rows = (data ?? []) as Queued[]
  const byAccount = new Map<string, Queued[]>()
  for (const row of rows) {
    if (!canStillReplyPrivately(row.created_at, now)) {
      await updateComment(db, row.id, { dm_status: 'expired', dm_error: EXPIRED_PRIVATE_REPLY_ERROR })
      continue
    }
    byAccount.set(row.account_id, [...(byAccount.get(row.account_id) ?? []), row])
  }

  let sent = 0
  for (const [accountId, queued] of byAccount) {
    try {
      if (!(await accountModuleEnabled(db, accountId, 'instagram_comments'))) continue
      const conn = await loadInstagramConnection(db, accountId)
      if (!conn) continue
      const settings = await loadInstagramSettings(db, accountId)
      let budget = await dmBudgetLeft(db, accountId, settings.dm_hourly_limit, now)
      if (budget <= 0) continue
      const rules = queued.some((q) => q.rule_id) ? await loadKeywordRules(db, accountId) : []
      for (const row of queued) {
        if (budget <= 0) break
        // Claim the row so two instances never send the same DM.
        const { data: claimed } = await db
          .from('instagram_comments')
          .update({ dm_status: 'sending', updated_at: new Date().toISOString() })
          .eq('id', row.id)
          .eq('dm_status', 'queued')
          .select('id')
        if (!claimed?.length) continue
        const post = row.media_id ? await ensurePost(db, conn, row.media_id).catch(() => null) : null
        const ctx = { commentId: row.comment_id, igsid: row.igsid, username: row.username, post }
        const rule = row.rule_id ? rules.find((r) => r.id === row.rule_id) : null
        let patch: Record<string, unknown>
        // Re-checked right before sending: the row may have waited.
        if (!canStillReplyPrivately(row.created_at)) patch = { dm_status: 'expired', dm_error: EXPIRED_PRIVATE_REPLY_ERROR }
        else if (rule) patch = await sendRuleDm(db, conn, rule, { ...ctx, keyword: null })
        else if (row.ai_private_reply) patch = await sendAiDm(db, conn, row.ai_private_reply, ctx)
        else patch = { dm_status: 'failed', dm_error: 'La regla ya no existe.' }
        if (!patch.dm_status) patch.dm_status = 'failed'
        await updateComment(db, row.id, patch)
        budget -= 1
        if (patch.dm_status !== 'failed') sent += 1
      }
    } catch (err) {
      console.error('[instagram] draining the DM queue failed for', accountId, safeErrorSummary(err))
    }
  }
  return sent
}
