// ============================================================
// /api/onboarding — the new customer's start wizard (migration 088,
// module `onboarding`). Owner/admin only.
//
//   GET   where the account stands: business name/type, WhatsApp
//         connected, agent written, hours saved, wizard finished.
//   POST  { step: 'business', business_name, business_type }
//           renames the account and applies the type's modules (through
//           the plan sync, or merged into the switches with no plan).
//           With module `agent_templates`, the new type's agent template
//           replaces the prompt while it is still an untouched template.
//         { step: 'agent', answers: { description, agent_name?, … } }
//           renders the business type's agent template with the answers
//           (agent-templates.ts), saves it as the prompt and turns the
//           agent on, keeping every other agent setting.
//         { step: 'complete' }  marks the wizard done (also "skip").
//   The password step has its own route: /api/onboarding/password.
// ============================================================

import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/super-admin/admin-client'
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
import { applyAgentTemplate, loadAgentTemplateRow } from '@/lib/onboarding/apply-template'
import {
  DEFAULT_TEMPLATE_ANSWERS,
  isUntouchedTemplatePrompt,
  parseTemplateAnswers,
} from '@/lib/onboarding/agent-templates'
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

    const [whatsapp, agent, template, authUser] = await Promise.all([
      admin.from('whatsapp_config').select('status').eq('account_id', accountId).maybeSingle(),
      admin.from('ai_configs').select('system_prompt, is_active').eq('account_id', accountId).maybeSingle(),
      loadAgentTemplateRow(admin, accountId).catch(() => null),
      admin.auth.admin.getUserById(userId),
    ])
    const password = passwordChangeFlag(authUser.data?.user)
    const type = isBusinessType(row.business_type) ? row.business_type : null
    const modules = row.enabled_modules
    const agentRow = agent.data as { system_prompt: string | null; is_active: boolean } | null
    // The form comes back with the owner's last answers (migration 092).
    // A prompt that no template render explains was written by hand: the
    // form warns that saving replaces it.
    const stored = template?.stored ?? null
    const answers = parseTemplateAnswers(type, stored?.answers ?? DEFAULT_TEMPLATE_ANSWERS)
    const customized = !isUntouchedTemplatePrompt(agentRow?.system_prompt, [
      ...(stored ? [{ type: stored.type, businessName: stored.business_name, answers: stored.answers }] : []),
      { type, businessName: row.name },
    ])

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
      agent_answers: answers,
      agent_answered: !!stored?.answers.description,
      agent_customized: customized,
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

async function saveBusiness(accountId: string, userId: string, body: Record<string, unknown>, row: AccountRow) {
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

  // The agent follows the business type while its prompt is an untouched
  // template. Best-effort: the business step is already saved.
  let agentTemplate: 'applied' | 'kept' | 'off' | 'failed' = 'off'
  if (await accountModuleEnabled(admin, accountId, 'agent_templates')) {
    const previousType = isBusinessType(row.business_type) ? row.business_type : null
    const result = await applyAgentTemplate(admin, accountId, {
      type,
      businessName: name,
      userId,
      mode: 'auto',
      previous: { type: previousType, businessName: row.name },
    }).catch((err) => {
      console.error('[onboarding] agent template failed:', err)
      return { ok: false as const, code: 'save_failed' }
    })
    agentTemplate = !result.ok ? 'failed' : result.applied ? 'applied' : 'kept'
  }
  return NextResponse.json({ ok: true, agent_template: agentTemplate })
}

async function saveAgent(accountId: string, userId: string, body: Record<string, unknown>, row: AccountRow) {
  const type = isBusinessType(row.business_type) ? row.business_type : 'general'
  // `answers` (current form); the old form sent the fields at the top level.
  const raw = body.answers && typeof body.answers === 'object' ? body.answers : body
  const answers = parseTemplateAnswers(type, raw)
  if (!answers.description) return bad('description_required')

  const result = await applyAgentTemplate(supabaseAdmin(), accountId, {
    type,
    businessName: row.name,
    userId,
    mode: 'answers',
    answers,
    autoReply: body.auto_reply !== false,
  })
  if (!result.ok) return bad(result.code, result.code === 'migration_pending' ? 409 : 500)
  return NextResponse.json({ ok: true, prompt: result.applied ? result.prompt : null })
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
        return saveBusiness(accountId, userId, body, row)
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
