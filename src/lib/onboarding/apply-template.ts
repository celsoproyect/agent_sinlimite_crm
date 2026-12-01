// ============================================================
// Server side of the agent templates (module `agent_templates`, on by
// default; migration 092 adds `ai_configs.agent_template`).
//
// applyAgentTemplate renders the business type's template and saves it as
// the agent's prompt:
//   - mode 'auto' (account created, business type or name changed): only
//     when the current prompt is empty or still exactly a template render
//     (stored answers, or the bare template of the previous type/name), so
//     a prompt the owner wrote or edited is never overwritten;
//   - mode 'answers' (onboarding agent step): always, with the owner's
//     answers.
// The agent is turned on; every other setting already saved is kept. A new
// agent row gets the onboarding defaults (no per-conversation cap unless
// ONBOARDING_AI_MAX_REPLIES_PER_CONVERSATION, no delay, temperature 0.7).
// Before 092 the answers aren't stored; everything else works the same.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import type { BusinessType } from '@/lib/accounts/business-types'
import { parseAgentSettings, saveAgentSettings } from '@/lib/ai/agent-settings'

import { onboardingReplyCap } from './agent-defaults'
import {
  AGENT_TEMPLATE_VERSION,
  isUntouchedTemplatePrompt,
  parseStoredTemplate,
  parseTemplateAnswers,
  renderAgentPrompt,
  type StoredAgentTemplate,
  type TemplateAnswers,
} from './agent-templates'

function isMissingColumn(code: string | undefined): boolean {
  return code === '42703' || code === 'PGRST204'
}

interface AgentRow {
  system_prompt: string | null
  auto_reply_enabled: boolean | null
  auto_reply_max_per_conversation: number | null
  reply_delay_seconds: number | null
  temperature: number | null
  agent_template?: unknown
}

const BASE_COLUMNS =
  'system_prompt, auto_reply_enabled, auto_reply_max_per_conversation, reply_delay_seconds, temperature'

/** The agent row, with `agent_template` when migration 092 has run. */
export async function loadAgentTemplateRow(
  db: SupabaseClient,
  accountId: string,
): Promise<{ row: AgentRow | null; stored: StoredAgentTemplate | null; migrated: boolean }> {
  const full = await db
    .from('ai_configs')
    .select(`${BASE_COLUMNS}, agent_template`)
    .eq('account_id', accountId)
    .maybeSingle()
  if (!full.error) {
    const row = full.data as AgentRow | null
    return { row, stored: parseStoredTemplate(row?.agent_template), migrated: true }
  }
  if (!isMissingColumn(full.error.code)) throw full.error
  const basic = await db.from('ai_configs').select(BASE_COLUMNS).eq('account_id', accountId).maybeSingle()
  if (basic.error) throw basic.error
  return { row: basic.data as AgentRow | null, stored: null, migrated: false }
}

export interface ApplyTemplateInput {
  type: BusinessType
  businessName: string
  userId?: string | null
  mode: 'auto' | 'answers'
  /** mode 'answers': the owner's answers. mode 'auto': ignored; the stored
   *  answers (if any) are reused with the new type/name. */
  answers?: TemplateAnswers
  /** mode 'auto': what the account was before this change, so a prompt
   *  that is still the old type's template counts as untouched. */
  previous?: { type: BusinessType | null; businessName: string }
  /** mode 'answers': the customer-facing switch (default on). */
  autoReply?: boolean
}

export type ApplyTemplateResult =
  | { ok: true; applied: true; prompt: string }
  | { ok: true; applied: false; reason: 'customized' }
  | { ok: false; code: string }

export async function applyAgentTemplate(
  db: SupabaseClient,
  accountId: string,
  input: ApplyTemplateInput,
): Promise<ApplyTemplateResult> {
  let loaded: Awaited<ReturnType<typeof loadAgentTemplateRow>>
  try {
    loaded = await loadAgentTemplateRow(db, accountId)
  } catch (err) {
    console.error('[agent template] load failed:', err)
    return { ok: false, code: 'save_failed' }
  }
  const { row, stored, migrated } = loaded

  let answers: TemplateAnswers
  if (input.mode === 'answers') {
    answers = parseTemplateAnswers(input.type, input.answers ?? {})
  } else {
    const candidates: Parameters<typeof isUntouchedTemplatePrompt>[1] = []
    if (stored) candidates.push({ type: stored.type, businessName: stored.business_name, answers: stored.answers })
    if (input.previous) candidates.push({ type: input.previous.type, businessName: input.previous.businessName })
    candidates.push({ type: input.type, businessName: input.businessName })
    if (!isUntouchedTemplatePrompt(row?.system_prompt, candidates)) {
      return { ok: true, applied: false, reason: 'customized' }
    }
    // Keep the owner's answers when the type changes; the new type drops
    // the fields it doesn't ask for.
    answers = parseTemplateAnswers(input.type, stored?.answers ?? {})
  }

  const prompt = renderAgentPrompt(input.type, answers, input.businessName)
  const settings = parseAgentSettings({
    system_prompt: prompt,
    is_active: true,
    auto_reply_enabled: input.mode === 'answers' ? input.autoReply !== false : (row?.auto_reply_enabled ?? true),
    auto_reply_max_per_conversation: row ? row.auto_reply_max_per_conversation : onboardingReplyCap(),
    reply_delay_seconds: row?.reply_delay_seconds ?? 0,
    temperature: row?.temperature ?? 0.7,
  })
  const saved = await saveAgentSettings(db, accountId, input.userId ?? null, settings)
  if (!saved.ok) return { ok: false, code: saved.code }

  if (migrated) {
    const record: StoredAgentTemplate = {
      type: input.type,
      version: AGENT_TEMPLATE_VERSION,
      business_name: input.businessName,
      answers,
    }
    const { error } = await db.from('ai_configs').update({ agent_template: record }).eq('account_id', accountId)
    if (error && !isMissingColumn(error.code)) console.error('[agent template] answers not stored:', error.message)
  }
  return { ok: true, applied: true, prompt }
}
