import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { replyToInstagramComment, sendInstagramPrivateReply } from '@/lib/instagram/api'
import { loadInstagramConnection } from '@/lib/instagram/connection'
import { findOrCreateContact, findOrCreateConversation } from '@/lib/instagram/contacts'
import { toInstagramText } from '@/lib/instagram/format'
import { commentRulesGuard, facebookCommentsEnabled } from '@/lib/instagram/page-api'
import { accountModuleEnabled } from '@/lib/modules-server'
import { replyToFacebookComment, sendFacebookPrivateReply } from '@/lib/messenger/api'
import { loadMessengerConnection } from '@/lib/messenger/connection'
import {
  findOrCreateContact as findOrCreateMessengerContact,
  findOrCreateConversation as findOrCreateMessengerConversation,
} from '@/lib/messenger/contacts'
import { rememberMessengerMid } from '@/lib/messenger/send'
import { rememberSentMid } from '@/lib/instagram/send'
import { threadReplyText } from '@/lib/instagram/keywords'
import { canStillReplyPrivately, isMetaRefusal } from '@/lib/comments/private-reply'

// A teammate answers a comment by hand. `public` posts a reply under it;
// `private` sends its one private DM (only if none went yet, within 7
// days of the comment) and opens the conversation in the inbox.
// Agents and up. A Facebook Page comment (`channel = 'facebook'`, 086)
// goes through the Page: public reply under it, private reply on Messenger.

// `sending`: the queue or another teammate is sending it right now.
const MESSAGED = ['sent', 'awaiting_tap', 'delivered', 'manual', 'sending']

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const guard = await commentRulesGuard('agent')
  if ('response' in guard) return guard.response
  const { ctx } = guard
  const { id } = await params
  const body = (await request.json().catch(() => null)) as { mode?: unknown; text?: unknown } | null
  const mode = body?.mode === 'private' ? 'private' : body?.mode === 'public' ? 'public' : null
  const text = typeof body?.text === 'string' ? body.text.trim().slice(0, 1000) : ''
  if (!mode || !text) return NextResponse.json({ error: 'invalid_body' }, { status: 400 })

  const admin = supabaseAdmin()
  const { data: comment } = await admin
    .from('instagram_comments')
    .select('*')
    .eq('id', id)
    .eq('account_id', ctx.accountId)
    .maybeSingle()
  if (!comment) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  const isFacebook = ((comment.channel as string | undefined) ?? 'instagram') === 'facebook'
  const channelOn = isFacebook
    ? await facebookCommentsEnabled(admin, ctx.accountId)
    : await accountModuleEnabled(admin, ctx.accountId, 'instagram')
  if (!channelOn) return NextResponse.json({ error: 'module_disabled' }, { status: 403 })
  const conn = isFacebook ? null : await loadInstagramConnection(admin, ctx.accountId)
  const page = isFacebook ? await loadMessengerConnection(admin, ctx.accountId) : null
  if (!conn && !page) return NextResponse.json({ error: 'not_connected' }, { status: 409 })
  const now = new Date().toISOString()

  try {
    if (mode === 'public') {
      const publicText = page ? text : threadReplyText(text, comment.username as string | null, comment.parent_id as string | null)
      const replyId = page
        ? await replyToFacebookComment(page.accessToken, comment.comment_id as string, publicText)
        : await replyToInstagramComment(conn!.accessToken, comment.comment_id as string, publicText)
      await admin
        .from('instagram_comments')
        .update({ public_reply_text: publicText, public_reply_id: replyId, status: 'replied', updated_at: now })
        .eq('id', id)
      return NextResponse.json({ ok: true })
    }

    if (MESSAGED.includes((comment.dm_status as string | null) ?? '')) {
      return NextResponse.json({ error: 'already_messaged' }, { status: 409 })
    }
    if (!canStillReplyPrivately(comment.created_at as string)) {
      return NextResponse.json({ error: 'too_old' }, { status: 409 })
    }
    // Claim it, so two teammates (or the queue) never send two private replies.
    const { data: claimed } = await admin
      .from('instagram_comments')
      .update({ dm_status: 'sending', updated_at: now })
      .eq('id', id)
      .or(`dm_status.is.null,dm_status.not.in.(${MESSAGED.join(',')})`)
      .select('id')
    if (!claimed?.length) return NextResponse.json({ error: 'already_messaged' }, { status: 409 })
    const sent = toInstagramText(text).slice(0, 1000)
    let result: { mid: string; recipientId: string | null }
    try {
      result = page
        ? await sendFacebookPrivateReply(page.pageId, page.accessToken, comment.comment_id as string, { text: sent })
        : await sendInstagramPrivateReply(conn!.accessToken, comment.comment_id as string, { kind: 'text', text: sent })
    } catch (err) {
      // Meta refused it: nothing went, a teammate may try again. Otherwise
      // we can't tell whether it arrived, so it stays as sent by hand.
      const message = err instanceof Error ? err.message : String(err)
      await admin
        .from('instagram_comments')
        .update({ dm_status: isMetaRefusal(err) ? 'failed' : 'manual', dm_error: message, updated_at: now })
        .eq('id', id)
      return NextResponse.json({ error: message }, { status: 502 })
    }
    let contact: { contact: { id: string } } | null = null
    let conv: { conversation: { id: string } } | null = null
    if (page) {
      // Messenger: the conversation needs the PSID the private reply returns.
      if (result.mid) rememberMessengerMid(result.mid)
      contact = result.recipientId ? await findOrCreateMessengerContact(admin, page, result.recipientId) : null
      conv = contact ? await findOrCreateMessengerConversation(admin, page, contact.contact.id) : null
    } else {
      rememberSentMid(result.mid)
      const igsid = result.recipientId || (comment.igsid as string)
      contact = await findOrCreateContact(admin, conn!, igsid, comment.username as string | null)
      conv = contact ? await findOrCreateConversation(admin, conn!, contact.contact.id) : null
    }
    if (conv) {
      await admin.from('messages').insert({
        conversation_id: conv.conversation.id,
        sender_type: 'agent',
        sender_id: ctx.userId,
        status: 'sent',
        content_type: 'text',
        content_text: sent,
        message_id: result.mid || null,
      })
      await admin
        .from('conversations')
        .update({ last_message_text: sent, last_message_at: now, updated_at: now })
        .eq('id', conv.conversation.id)
    }
    await admin
      .from('instagram_comments')
      .update({
        dm_status: 'manual',
        dm_error: null,
        status: 'replied',
        contact_id: contact?.contact.id ?? null,
        conversation_id: conv?.conversation.id ?? null,
        updated_at: now,
      })
      .eq('id', id)
    return NextResponse.json({ ok: true, conversationId: conv?.conversation.id ?? null })
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 502 })
  }
}
