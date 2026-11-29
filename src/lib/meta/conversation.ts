import type { SupabaseClient } from '@supabase/supabase-js'
import { messagingWindow, type MessagingWindow } from './window'

/** When the customer last wrote in this conversation (null = never). */
export async function lastCustomerMessageAt(db: SupabaseClient, conversationId: string): Promise<string | null> {
  const { data, error } = await db
    .from('messages')
    .select('created_at')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'customer')
    .order('created_at', { ascending: false })
    .limit(1)
  if (error) {
    console.error('[meta] reading the last customer message failed:', error.code ?? error.message)
    return null
  }
  return (data?.[0]?.created_at as string | undefined) ?? null
}

/** The window a person on the team is answering in (Instagram/Messenger inbox sends). */
export async function humanReplyWindow(db: SupabaseClient, conversationId: string, now: Date = new Date()): Promise<MessagingWindow> {
  return messagingWindow(await lastCustomerMessageAt(db, conversationId), now)
}
