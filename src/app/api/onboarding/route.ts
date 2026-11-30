// ============================================================
// /api/onboarding — the new customer's start wizard (migration 088,
// module `onboarding`). Owner/admin only.
//
//   GET   where the account stands: business name/type, WhatsApp
//         connected, agent written, hours saved, wizard finished.
//   POST  { step: 'business', business_name, business_type }
//           renames the account and applies the type's modules (through
//           the plan sync, or merged into the switches with no plan).
//         { step: 'agent', description, offerings?, location?, tone, extra? }
//           writes the agent's prompt (buildOnboardingPrompt) and turns
//           it on, keeping every other agent setting.
//         { step: 'complete' }  marks the wizard done (also "skip").
//   The password step has its own route: /api/onboarding/password.
// ============================================================

import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/super-admin/admin-client'
import { onboardingReplyCap } from '@/lib/onboarding/agent-defaults'
import { accountModuleEnabled } from '@/lib/modules-server'
import { isModuleEnabled, type EnabledModules } from '@/lib/modules'
import {
  businessTypeModules,
  isBusinessType,
  usesAppointmentAgenda,
  type BusinessType,
} from '@/lib/accounts/business-types'
import { cleanText } from '@/lib/accounts/provision'
import { passwordChangeFlag } from '@/lib/accounts/password-flag'
import { clearPlanCache, isMissingSchema, syncAccountModules } from '@/lib/plans/server'
import { parseAgentSettings, saveAgentSettings } from '@/lib/ai/agent-settings'
import { buildOnboardingPrompt, isOnboardingTone } from '@/lib/onboarding/prompt'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'

function bad(code: string, status = 400) {
  return NextResponse.json({ error: code, code }, { status })
}

interface AccountRow {
  name: string
  plan_id: string | null
  enabled_modules: EnabledModules | null
  booking_settings: { hours?: unknown } | null
  business_type?: string | null
  onboarding_completed_at?: string | null
}

async function loadAccount(accountId: string): Promise<{ row: AccountRow | null; migrated: boolean }> {
  const admin = supabaseAdmin()
  const full = await admin
    .from('accounts')
    .select('name, plan_id, enabled_modules, booking_settings, business_type, onboarding_completed_at')
    .eq('id', accountId)
    .maybeSingle()
  if (!full.error) return { row: full.data as AccountRow | null, migrated: true }
  if (!isMissingSchema(full.error.code)) throw full.error
  const basic = await admin
    .from('accounts')
    .select('name, plan_id, enabled_modules, booking_settings')
    .eq('id', accountId)
    .maybeSingle()
  if (basic.error) throw basic.error
  return { row: basic.data as AccountRow | null, migrated: false }
}

function hoursSaved(settings: AccountRow['booking_settings']): boolean {
  const hours = settings?.hours
  return !!hours && typeof hours === 'object' && Object.keys(hours as object).length > 0
}

export async function GET() {
  try {
    const { accountId, userId } = await requireRole('admin')
    const admin = supabaseAdmin()
    const { row, migrated } = await loadAccount(accountId)
    if (!row) return bad('account_not_found', 404)

    const [whatsapp, agent, authUser] = await Promise.all([
      admin.from('whatsapp_config').select('status').eq('account_id', accountId).maybeSingle(),
      admin.from('ai_configs').select('system_prompt, is_active').eq('account_id', accountId).maybeSingle(),
      admin.auth.admin.getUserById(userId),
    ])
    const password = passwordChangeFlag(authUser.data?.user)
    const type = isBusinessType(row.business_type) ? row.business_type : null
    const modules = row.enabled_modules
    const agentRow = agent.data as { system_prompt: string | null; is_active: boolean } | null

    return NextResponse.json({
      migrated,
      enabled: isModuleEnabled(modules, 'onboarding'),
      // Before 088 there is no marker, so the wizard never forces itself.
      completed: !migrated || !!row.onboarding_completed_at,
      business_name: row.name,
      business_type: type,
      has_plan: !!row.plan_id,
      whatsapp_connected: (whatsapp.data as { status?: string } | null)?.status === 'connected',
      embedded_signup: isModuleEnabled(modules, 'whatsapp_embedded_signup'),
      agent_configured: !!agentRow?.system_prompt?.trim(),
      agent_active: !!agentRow?.is_active,
      hours_saved: hoursSaved(row.booking_settings),
      uses_agenda: usesAppointmentAgenda(type) && isModuleEnabled(modules, 'agenda'),
      restaurant: isModuleEnabled(modules, 'restaurant'),
      events: isModuleEnabled(modules, 'events'),
      // Temporary password (super-admin-created logins): `enforced` comes
      // from app_metadata and keeps the dashboard sending them here.
      must_change_password: password.required,
      password_change_enforced: password.enforced,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

async function saveBusiness(accountId: string, body: Record<string, unknown>, row: AccountRow) {
  const admin = supabaseAdmin()
  const name = cleanText(body.business_name)
  if (!name) return bad('business_name_required')
  const type: BusinessType = isBusinessType(body.business_type) ? body.business_type : 'general'

  const update: Record<string, unknown> = { name, business_type: type }
  // No plan: nothing rewrites the switches, so merge the type's modules
  // into the current ones (a plan account gets them from the plan sync).
  if (!row.plan_id) update.enabled_modules = { ...(row.enabled_modules ?? {}), ...businessTypeModules(type) }

  let { data, error } = await admin.from('accounts').update(update).eq('id', accountId).select('id')
  if (error && isMissingSchema(error.code)) {
    delete update.business_type
    ;({ data, error } = await admin.from('accounts').update(update).eq('id', accountId).select('id'))
  }
  if (error || !data || data.length === 0) {
    console.error('[onboarding] business save failed:', error ?? 'no rows')
    return bad('save_failed', 500)
  }
  if (row.plan_id) await syncAccountModules(admin, accountId)
  clearPlanCache(accountId)
  return NextResponse.json({ ok: true })
}

async function saveAgent(accountId: string, userId: string, body: Record<string, unknown>, row: AccountRow) {
  const admin = supabaseAdmin()
  const description = cleanText(body.description, 1500)
  if (!description) return bad('description_required')
  const tone = isOnboardingTone(body.tone) ? body.tone : 'friendly'
  const prompt = buildOnboardingPrompt({
    businessName: row.name,
    businessType: isBusinessType(row.business_type) ? row.business_type : null,
    description,
    offerings: typeof body.offerings === 'string' ? body.offerings : '',
    location: cleanText(body.location, 300),
    tone,
    extra: typeof body.extra === 'string' ? body.extra : '',
  })

  // Keep whatever the agent already had; only the prompt and the
  // on-switches change. A brand-new agent is unlimited per conversation
  // unless ONBOARDING_AI_MAX_REPLIES_PER_CONVERSATION opts in to a cap.
  const { data: current } = await admin
    .from('ai_configs')
    .select('auto_reply_max_per_conversation, reply_delay_seconds, temperature')
    .eq('account_id', accountId)
    .maybeSingle()
  const existing = (current ?? {}) as Record<string, unknown>
  const settings = parseAgentSettings({
    auto_reply_max_per_conversation: 'auto_reply_max_per_conversation' in existing
      ? existing.auto_reply_max_per_conversation
      : onboardingReplyCap(),
    reply_delay_seconds: existing.reply_delay_seconds ?? 0,
    temperature: existing.temperature ?? 0.7,
    system_prompt: prompt,
    is_active: true,
    auto_reply_enabled: body.auto_reply !== false,
  })
  const result = await saveAgentSettings(admin, accountId, userId, settings)
  if (!result.ok) return bad(result.code, result.code === 'migration_pending' ? 409 : 500)
  return NextResponse.json({ ok: true, prompt })
}

async function complete(accountId: string) {
  const { data, error } = await supabaseAdmin()
    .from('accounts')
    .update({ onboarding_completed_at: new Date().toISOString() })
    .eq('id', accountId)
    .select('id')
  if (error && isMissingSchema(error.code)) return NextResponse.json({ ok: true })
  if (error || !data || data.length === 0) {
    console.error('[onboarding] complete failed:', error ?? 'no rows')
    return bad('save_failed', 500)
  }
  return NextResponse.json({ ok: true })
}

export async function POST(request: Request) {
  try {
    const { accountId, userId } = await requireRole('admin')
    const limit = checkRateLimit(`onboarding:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)
    if (!(await accountModuleEnabled(supabaseAdmin(), accountId, 'onboarding'))) {
      return bad('module_disabled', 403)
    }

    const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>
    const { row } = await loadAccount(accountId)
    if (!row) return bad('account_not_found', 404)

    switch (body.step) {
      case 'business':
        return saveBusiness(accountId, body, row)
      case 'agent':
        return saveAgent(accountId, userId, body, row)
      case 'complete':
        return complete(accountId)
      default:
        return bad('invalid_step')
    }
  } catch (err) {
    return toErrorResponse(err)
  }
}
