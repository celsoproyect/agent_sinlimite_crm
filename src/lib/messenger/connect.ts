import type { SupabaseClient } from '@supabase/supabase-js'
import { decrypt, encrypt } from '@/lib/whatsapp/encryption'
import { logMetaError } from '@/lib/meta/log'
import { subscribeMessengerPage, type FacebookPage } from './api'
import { isMissingTable } from './connection'
import { cancelScheduledMessengerPurge, purgeMessengerData } from './data-deletion'
import { purgeBeforeSwitchingAccount } from '@/lib/instagram/data-deletion'

// ============================================================
// Connecting a Facebook Page (Canales → Facebook Messenger). Shared by
// the OAuth callback (one Page: connected right away) and the Page
// chooser (several Pages: the person picks one).
// ============================================================

export type MessengerConnectResult = 'connected' | 'in_use' | 'migration' | 'no_messaging' | 'error'

/**
 * Subscribes the app to the Page's webhooks and saves its token
 * (encrypted). A Page belongs to one CRM account only: webhooks are
 * routed by its id, so another account can't take it over.
 */
export async function connectMessengerPage(
  db: SupabaseClient,
  opts: { accountId: string; userId: string; fbUserId: string | null; page: FacebookPage },
): Promise<MessengerConnectResult> {
  const { accountId, userId, fbUserId, page } = opts
  if (!page.canMessage) return 'no_messaging'

  const { data: owner, error: ownerErr } = await db
    .from('messenger_connections')
    .select('account_id')
    .eq('page_id', page.id)
    .maybeSingle()
  if (ownerErr && isMissingTable(ownerErr)) return 'migration'
  if (owner && owner.account_id !== accountId) return 'in_use'

  try {
    await subscribeMessengerPage(page.id, page.accessToken)
  } catch (err) {
    // Without the subscription no message would ever arrive: refuse to
    // show "connected" for a Page that can't receive.
    logMetaError('messenger', 'page subscription failed', err)
    return 'error'
  }

  // Another Page than before: what came from the previous one goes now,
  // so its posts and chats never mix with the new Page's (and the purge
  // scheduled at disconnect can't hit the new Page's data).
  const { data: current } = await db
    .from('messenger_connections')
    .select('page_id')
    .eq('account_id', accountId)
    .maybeSingle()
  try {
    await purgeBeforeSwitchingAccount(db, {
      platform: 'messenger',
      accountId,
      newId: page.id,
      previousId: (current?.page_id as string | undefined) ?? null,
      purge: purgeMessengerData,
    })
  } catch (err) {
    console.error('[messenger] purging the previous Page failed:', err instanceof Error ? err.message : err)
    return 'error'
  }

  const now = new Date().toISOString()
  const { data, error } = await db
    .from('messenger_connections')
    .upsert(
      {
        account_id: accountId,
        page_id: page.id,
        page_name: page.name,
        page_picture_url: page.pictureUrl,
        access_token: encrypt(page.accessToken),
        fb_user_id: fbUserId,
        connected_by: userId,
        updated_at: now,
      },
      { onConflict: 'account_id' },
    )
    .select('account_id')
  if (error || !data?.length) {
    if (error && !isMissingTable(error)) console.error('[messenger] saving the connection failed:', error.code)
    return isMissingTable(error) ? 'migration' : 'error'
  }
  // Reconnecting the same Page keeps its history (no purge).
  await cancelScheduledMessengerPurge(db, accountId, page.id)
  return 'connected'
}

// While the person picks a Page, their (long-lived) user token waits in
// a short-lived httpOnly cookie, encrypted, bound to the account and
// user that started. Nothing of it is stored in the database.
export const PENDING_COOKIE = 'msgr_pending'
export const PENDING_TTL_SECONDS = 15 * 60

interface PendingLogin {
  accountId: string
  userId: string
  fbUserId: string | null
  userToken: string
  exp: number
}

export function sealPendingLogin(p: Omit<PendingLogin, 'exp'>, now: number = Date.now()): string {
  return encrypt(JSON.stringify({ ...p, exp: now + PENDING_TTL_SECONDS * 1000 }))
}

export function openPendingLogin(
  value: string | undefined | null,
  who: { accountId: string; userId: string },
  now: number = Date.now(),
): PendingLogin | null {
  if (!value) return null
  try {
    const p = JSON.parse(decrypt(value)) as PendingLogin
    if (!p || typeof p.userToken !== 'string' || typeof p.exp !== 'number') return null
    if (p.exp < now) return null
    if (p.accountId !== who.accountId || p.userId !== who.userId) return null
    return p
  } catch {
    return null
  }
}
