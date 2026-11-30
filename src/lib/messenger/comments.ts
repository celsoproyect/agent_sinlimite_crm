import type { SupabaseClient } from '@supabase/supabase-js'
import { accountModuleEnabled } from '@/lib/modules-server'
import { addContactTagAndDispatch } from '@/lib/contacts/tag-events'
import {
  canStillReplyPrivately,
  EXPIRED_PRIVATE_REPLY_ERROR,
  isMetaRefusal,
  PRIVATE_REPLY_WINDOW_MS,
} from '@/lib/comments/private-reply'
import { deliverRuleContent, loadKeywordRules, privateReplyFor, type PostRow, type RuleSenders } from '@/lib/instagram/comments'
import { normalizeRule, pickPublicReply, pickRule, ruleContentText, rulesForChannel, type KeywordRule } from '@/lib/instagram/keywords'
import { toInstagramText } from '@/lib/instagram/format'
import { safeErrorSummary } from '@/lib/meta/log'
import {
  fetchFacebookPost,
  listFacebookPagePosts,
  replyToFacebookComment,
  sendFacebookPrivateReply,
  type FacebookPost,
} from './api'
import type { MessengerConnection } from './connection'
import { findOrCreateContact, findOrCreateConversation, saveSource } from './contacts'
import { messengerEngineSendMedia, messengerEngineSendText, rememberMessengerMid } from './send'
import type { FacebookComment } from './webhook'

// ============================================================
// Keyword rules on Facebook Page post comments (feature module
// `facebook_comments`, on top of `messenger`; migration 086). The same
// rules and screen as Instagram comments: a rule answers on Facebook when
// its `channels` include 'facebook'.
//
// Meta's Messenger private-reply rules (docs/meta-app-review/
// AUTOMATIZACION_COMENTARIOS.md):
//   - ONE private reply per comment (`recipient: { comment_id }`), within
//     7 days (we stop 1 hour earlier);
//   - nothing more until the person answers; their answer (tapping the
//     button or writing) opens the 24-hour window, and only then the
//     rule's link, file, catalog item and automation go;
//   - the optional public reply under the comment is per rule
//     (`facebook_public_reply`, off by default).
//
// Isolation from Instagram, in the shared `instagram_comments` log:
// Facebook rows carry `channel = 'facebook'` and `source = 'facebook'`
// (the Instagram report only counts comment/live), never set
// `dm_sent_at` (Instagram's hourly budget) and never queue. `igsid` holds
// the commenter's id from the webhook (for "once per person"); the
// conversation is opened with the PSID that the private reply returns.
// A Page belongs to one CRM account (`findMessengerConnectionByPage`),
// so a comment can only be written into, and answered from, that account.
// ============================================================

const MESSENGER_SENDERS: RuleSenders = {
  label: 'messenger',
  text: messengerEngineSendText,
  media: messengerEngineSendMedia,
}

function isPendingMigration(error: { code?: string } | null | undefined): boolean {
  return ['42703', 'PGRST204', '42P01', 'PGRST205'].includes(error?.code ?? '')
}

function postRow(accountId: string, p: FacebookPost, now: string) {
  return {
    account_id: accountId,
    media_id: p.id,
    channel: 'facebook',
    caption: p.message,
    media_type: p.pictureUrl ? 'IMAGE' : 'TEXT',
    media_product_type: 'FEED',
    permalink: p.permalink,
    media_url: p.pictureUrl,
    thumbnail_url: p.pictureUrl,
    posted_at: p.createdAt,
    synced_at: now,
  }
}

/** Pulls the Page's latest posts into `instagram_posts` (channel 'facebook'). Returns how many. */
export async function syncFacebookPosts(db: SupabaseClient, conn: MessengerConnection): Promise<number> {
  const posts = await listFacebookPagePosts(conn.pageId, conn.accessToken)
  if (posts.length > 0) {
    const now = new Date().toISOString()
    const { error } = await db
      .from('instagram_posts')
      .upsert(posts.map((p) => postRow(conn.accountId, p, now)), { onConflict: 'account_id,media_id' })
    if (error) throw new Error(error.message)
  }
  await pruneOtherPagesPosts(db, conn)
  return posts.length
}

/**
 * Drops saved Facebook posts (and their comment log rows) of a Page that is
 * no longer the connected one. A Page post id is `<page-id>_<post-id>`, so
 * no Graph call is needed. Best-effort: a failure only logs.
 */
export async function pruneOtherPagesPosts(db: SupabaseClient, conn: MessengerConnection): Promise<string[]> {
  try {
    const { data, error } = await db
      .from('instagram_posts')
      .select('media_id')
      .eq('account_id', conn.accountId)
      .eq('channel', 'facebook')
    if (error) {
      if (isPendingMigration(error)) return []
      throw error
    }
    const prefix = `${conn.pageId}_`
    const foreign = ((data ?? []) as { media_id: string }[]).map((p) => p.media_id).filter((id) => !id.startsWith(prefix))
    if (foreign.length === 0) return []
    const comments = await db
      .from('instagram_comments')
      .delete()
      .eq('account_id', conn.accountId)
      .eq('channel', 'facebook')
      .in('media_id', foreign)
    if (comments.error) throw comments.error
    const del = await db
      .from('instagram_posts')
      .delete()
      .eq('account_id', conn.accountId)
      .eq('channel', 'facebook')
      .in('media_id', foreign)
    if (del.error) throw del.error
    return foreign
  } catch (err) {
    console.error('[messenger] pruning posts of other pages failed:', safeErrorSummary(err))
    return []
  }
}

async function ensureFacebookPost(db: SupabaseClient, conn: MessengerConnection, postId: string): Promise<PostRow | null> {
  const { data } = await db
    .from('instagram_posts')
    .select('media_id, caption, media_type, media_product_type, permalink, media_url, thumbnail_url, posted_at')
    .eq('account_id', conn.accountId)
    .eq('media_id', postId)
    .maybeSingle()
  if (data) return data as PostRow
  const post = await fetchFacebookPost(conn.accessToken, postId)
  if (!post) return null
  const row = postRow(conn.accountId, post, new Date().toISOString())
  const { error } = await db.from('instagram_posts').upsert(row, { onConflict: 'account_id,media_id' })
  if (error && !isPendingMigration(error)) console.error('[messenger] saving the post failed:', safeErrorSummary(error))
  return row
}

async function updateComment(db: SupabaseClient, id: string, patch: Record<string, unknown>): Promise<void> {
  const { error } = await db
    .from('instagram_comments')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', id)
  if (error) console.error('[messenger] updating the comment log failed:', safeErrorSummary(error))
}

/** New Page comments from the webhook. Never throws for one bad comment. */
export async function processFacebookComments(
  db: SupabaseClient,
  conn: MessengerConnection,
  comments: FacebookComment[],
): Promise<void> {
  if (comments.length === 0) return
  if (!(await accountModuleEnabled(db, conn.accountId, 'facebook_comments'))) return
  for (const comment of comments) {
    try {
      await processFacebookComment(db, conn, comment)
    } catch (err) {
      console.error('[messenger] page comment failed:', safeErrorSummary(err))
    }
  }
}

async function processFacebookComment(db: SupabaseClient, conn: MessengerConnection, comment: FacebookComment): Promise<void> {
  // Claim the comment: a redelivered webhook conflicts here and stops.
  // Before migration 086 the `channel` column is missing: nothing happens.
  const { data: claimed, error: claimErr } = await db
    .from('instagram_comments')
    .insert({
      account_id: conn.accountId,
      channel: 'facebook',
      source: 'facebook',
      comment_id: comment.commentId,
      media_id: comment.postId,
      parent_id: comment.parentId,
      igsid: comment.fromId,
      username: comment.fromName,
      text: comment.text,
    })
    .select('id')
    .single()
  if (claimErr) {
    if (claimErr.code !== '23505' && !isPendingMigration(claimErr)) {
      console.error('[messenger] logging the comment failed:', safeErrorSummary(claimErr))
    }
    return
  }
  const logId = claimed.id as string

  const post = await ensureFacebookPost(db, conn, comment.postId).catch(() => null)
  const rules = rulesForChannel(await loadKeywordRules(db, conn.accountId), 'facebook')
  const hit = pickRule(rules, { mediaId: comment.postId, text: comment.text })
  if (!hit) {
    await updateComment(db, logId, { status: 'no_match' })
    return
  }
  const { rule, keyword } = hit
  const patch: Record<string, unknown> = { rule_id: rule.id, status: 'replied' }

  // 1. The optional public reply (per rule, off by default).
  if (rule.facebook_public_reply) {
    const publicText = facebookPublicReply(rule.public_replies, comment.fromName)
    if (publicText) {
      try {
        patch.public_reply_id = await replyToFacebookComment(conn.accessToken, comment.commentId, publicText)
        patch.public_reply_text = publicText
      } catch (err) {
        patch.dm_error = `Respuesta pública: ${err instanceof Error ? err.message : String(err)}`
      }
    }
  }

  // 2. The one private reply.
  if (!canStillReplyPrivately(comment.createdAt)) {
    patch.dm_status = 'expired'
    patch.dm_error = EXPIRED_PRIVATE_REPLY_ERROR
  } else if (rule.once_per_user && (await alreadyMessaged(db, conn.accountId, rule.id, comment.fromId, logId))) {
    patch.dm_status = 'repeat'
  } else {
    Object.assign(patch, await sendFacebookRuleDm(db, conn, rule, { comment, post, keyword }))
  }
  await updateComment(db, logId, patch)
}

/**
 * One of the rule's public reply versions. `{{username}}` becomes the
 * commenter's first name, letters only (Facebook has no @handles to
 * mention). Pure.
 */
export function facebookPublicReply(replies: string[], fromName: string | null, random: () => number = Math.random): string | null {
  // The name is the commenter's own text: keep only letters (no links,
  // @mentions or numbers can ride into a public reply under the Page).
  const first = (fromName?.trim().split(/\s+/)[0] ?? '').replace(/[^\p{L}\p{M}'-]/gu, '').slice(0, 30)
  const named = replies.map((r) => r.replace(/\{\{\s*username\s*\}\}/gi, first))
  return pickPublicReply(named, null, random)
}

async function alreadyMessaged(db: SupabaseClient, accountId: string, ruleId: string, fromId: string, exceptId: string): Promise<boolean> {
  const { data } = await db
    .from('instagram_comments')
    .select('id')
    .eq('account_id', accountId)
    .eq('channel', 'facebook')
    .eq('rule_id', ruleId)
    .eq('igsid', fromId)
    .in('dm_status', ['sent', 'awaiting_tap', 'delivered'])
    .neq('id', exceptId)
    .limit(1)
  return (data?.length ?? 0) > 0
}

/**
 * Sends the rule's single private reply and opens the Messenger
 * conversation. Returns the comment-log fields to save.
 */
async function sendFacebookRuleDm(
  db: SupabaseClient,
  conn: MessengerConnection,
  rule: KeywordRule,
  ctx: { comment: FacebookComment; post: PostRow | null; keyword: string | null },
): Promise<Record<string, unknown>> {
  // "Follow me first" is an Instagram check: on Facebook the button is the rule's own.
  const reply = privateReplyFor({ ...rule, require_follow: false })
  if (!reply) return {}

  let sentText = toInstagramText(reply.text)
  let status: 'sent' | 'awaiting_tap' = reply.button ? 'awaiting_tap' : 'sent'
  let result: { mid: string; recipientId: string | null }
  try {
    result = await sendFacebookPrivateReply(conn.pageId, conn.accessToken, ctx.comment.commentId, {
      text: sentText,
      button: reply.button,
    })
  } catch (err) {
    // Only when Meta refused the button (4xx: nothing reached the person)
    // does the content go instead, still as the one private reply.
    const content = toInstagramText(ruleContentText(rule))
    if (!reply.button || !content || !isMetaRefusal(err)) {
      return { dm_status: 'failed', dm_error: err instanceof Error ? err.message : String(err) }
    }
    try {
      result = await sendFacebookPrivateReply(conn.pageId, conn.accessToken, ctx.comment.commentId, { text: content })
      sentText = content
      status = 'sent'
    } catch (err2) {
      return { dm_status: 'failed', dm_error: err2 instanceof Error ? err2.message : String(err2) }
    }
  }
  if (result.mid) rememberMessengerMid(result.mid)
  // Without the PSID there's no conversation to open; the button still
  // works (the tap carries the rule id).
  if (!result.recipientId) return { dm_status: status }

  const contactOutcome = await findOrCreateContact(db, conn, result.recipientId)
  if (!contactOutcome) return { dm_status: status }
  const contactId = contactOutcome.contact.id
  const convResult = await findOrCreateConversation(db, conn, contactId)
  const conversationId = convResult?.conversation.id ?? null
  const button = reply.button && status === 'awaiting_tap' ? reply.button : null
  if (conversationId) {
    const now = new Date().toISOString()
    await saveSource(db, conversationId, {
      type: 'comment',
      id: ctx.comment.postId,
      url: ctx.post?.permalink ?? ctx.comment.permalink ?? null,
      title: ctx.post?.caption ? ctx.post.caption.slice(0, 200) : null,
      ref: ctx.keyword,
      at: now,
    })
    await db.from('messages').insert({
      conversation_id: conversationId,
      sender_type: 'bot',
      status: 'sent',
      content_type: button ? 'interactive' : 'text',
      content_text: sentText,
      message_id: result.mid || null,
      ai_generated: false,
      ...(button ? { interactive_payload: { kind: 'buttons', body: sentText, buttons: [{ id: button.payload, title: button.title }] } } : {}),
    })
    await db
      .from('conversations')
      .update({ last_message_text: sentText, last_message_at: now, updated_at: now })
      .eq('id', conversationId)
  }
  if (rule.tag_id) {
    await addContactTagAndDispatch({
      db,
      accountId: conn.accountId,
      contactId,
      tagId: rule.tag_id,
      context: conversationId ? { conversation_id: conversationId } : {},
    }).catch((err) => console.error('[messenger] tagging the commenter failed:', safeErrorSummary(err)))
  }
  return { dm_status: status, contact_id: contactId, conversation_id: conversationId }
}

/**
 * The person answered a Page comment rule's private reply (tapped its
 * button or wrote back) in Messenger: the 24-hour window is open, so the
 * rule's content goes now, once. Returns true when it was delivered.
 */
export async function deliverPendingFacebookRuleContent(
  db: SupabaseClient,
  conn: MessengerConnection,
  args: { contactId: string; conversationId: string; tappedRuleId: string | null },
): Promise<boolean> {
  let query = db
    .from('instagram_comments')
    .select('*')
    .eq('account_id', conn.accountId)
    .eq('channel', 'facebook')
    .eq('conversation_id', args.conversationId)
    .eq('dm_status', 'awaiting_tap')
    .gte('created_at', new Date(Date.now() - PRIVATE_REPLY_WINDOW_MS).toISOString())
    .order('created_at', { ascending: false })
    .limit(1)
  if (args.tappedRuleId) query = query.eq('rule_id', args.tappedRuleId)
  const { data: rows, error } = await query
  if (error) {
    if (!isPendingMigration(error)) console.error('[messenger] pending rule lookup failed:', safeErrorSummary(error))
    return false
  }
  const pending = (rows?.[0] as { id: string; rule_id: string | null } | undefined) ?? null
  const ruleId = args.tappedRuleId ?? pending?.rule_id ?? null
  if (!ruleId) return false

  const { data: ruleRow } = await db
    .from('instagram_keyword_rules')
    .select('*')
    .eq('id', ruleId)
    .eq('account_id', conn.accountId)
    .maybeSingle()
  const rule = ruleRow ? normalizeRule(ruleRow as Record<string, unknown>) : null
  if (!rule || !rule.channels.includes('facebook')) return false

  // Claim it before sending, so a double tap delivers once. A tap with no
  // pending row (already delivered) sends nothing.
  if (!pending) return false
  const { data: claimed } = await db
    .from('instagram_comments')
    .update({ dm_status: 'delivered', updated_at: new Date().toISOString() })
    .eq('id', pending.id)
    .eq('dm_status', 'awaiting_tap')
    .select('id')
  if (!claimed?.length) return true

  await deliverRuleContent(db, rule, { accountId: conn.accountId, conversationId: args.conversationId, contactId: args.contactId }, MESSENGER_SENDERS)
  return true
}
