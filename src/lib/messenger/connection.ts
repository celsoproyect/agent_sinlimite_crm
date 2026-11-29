import type { SupabaseClient } from '@supabase/supabase-js'
import { decrypt } from '@/lib/whatsapp/encryption'

// The Facebook Page an account connected for Messenger (migration 085).
// Read only with the service role: the table has RLS on and no
// policies, because it holds the Page token (encrypted, AES-256-GCM).

export interface MessengerConnection {
  accountId: string
  pageId: string
  pageName: string | null
  pagePictureUrl: string | null
  accessToken: string
  fbUserId: string | null
  aiEnabled: boolean
  connectedBy: string | null
}

interface ConnectionRow {
  account_id: string
  page_id: string
  page_name: string | null
  page_picture_url: string | null
  access_token: string
  fb_user_id: string | null
  ai_enabled: boolean
  connected_by: string | null
}

export const MESSENGER_CONNECTION_COLUMNS =
  'account_id, page_id, page_name, page_picture_url, access_token, fb_user_id, ai_enabled, connected_by'

/** Postgres/PostgREST "relation does not exist": migration 085 not run yet. */
export function isMissingTable(error: { code?: string } | null | undefined): boolean {
  return error?.code === '42P01' || error?.code === 'PGRST205'
}

export function toMessengerConnection(row: ConnectionRow): MessengerConnection | null {
  try {
    return {
      accountId: row.account_id,
      pageId: row.page_id,
      pageName: row.page_name,
      pagePictureUrl: row.page_picture_url,
      accessToken: decrypt(row.access_token),
      fbUserId: row.fb_user_id,
      aiEnabled: row.ai_enabled,
      connectedBy: row.connected_by,
    }
  } catch {
    console.error('[messenger] could not decrypt the Page token for account', row.account_id)
    return null
  }
}

export async function loadMessengerConnection(db: SupabaseClient, accountId: string): Promise<MessengerConnection | null> {
  const { data, error } = await db
    .from('messenger_connections')
    .select(MESSENGER_CONNECTION_COLUMNS)
    .eq('account_id', accountId)
    .maybeSingle()
  if (error) {
    if (!isMissingTable(error)) console.error('[messenger] loading the connection failed:', error.code)
    return null
  }
  return data ? toMessengerConnection(data as ConnectionRow) : null
}

/** The connection a webhook belongs to, by `entry.id` (the Page id). One Page = one account. */
export async function findMessengerConnectionByPage(db: SupabaseClient, pageId: string): Promise<MessengerConnection | null> {
  const { data, error } = await db
    .from('messenger_connections')
    .select(MESSENGER_CONNECTION_COLUMNS)
    .eq('page_id', pageId)
    .maybeSingle()
  if (error) {
    if (!isMissingTable(error)) console.error('[messenger] connection lookup failed:', error.code)
    return null
  }
  return data ? toMessengerConnection(data as ConnectionRow) : null
}
