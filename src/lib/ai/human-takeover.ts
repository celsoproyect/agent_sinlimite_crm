import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Re-read right before the AI sends: true when a person took the thread
 * after the auto-reply started (a WhatsApp Business app / Instagram app
 * echo pauses the AI, a teammate assigned or paused it). A failed read
 * counts as taken over, so the AI never talks over a human by mistake.
 */
export async function humanTookOver(db: SupabaseClient, conversationId: string): Promise<boolean> {
  const { data, error } = await db
    .from('conversations')
    .select('assigned_agent_id, ai_autoreply_disabled')
    .eq('id', conversationId)
    .maybeSingle()
  if (error || !data) return true
  return !!data.assigned_agent_id || data.ai_autoreply_disabled === true
}
