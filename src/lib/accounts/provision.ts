// ============================================================
// Provision a client account (migration 088), shared by
// Super admin → "Crear cuenta de cliente" and the public trial signup.
//
// The auth user is created first; handle_new_user (017, replaced in 088)
// creates its account (suspended) and owner profile. This then gives the
// account its name, business type, plan, status and expiry, marks the
// onboarding wizard pending and writes the plan's modules. If any step
// fails, the user and its account are deleted, so a half-made account
// never stays behind.
//
// Last, the business type's agent template becomes the agent's prompt
// (module `agent_templates`), so the agent is preconfigured from the
// start. Best-effort: it never fails the provisioning.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { addDaysISO } from '@/lib/bookings/ranges'
import { businessToday } from '@/lib/business-timezone'
import { endOfBusinessDay } from '@/lib/plans/parse'
import { clearPlanCache, isMissingSchema, syncAccountModules } from '@/lib/plans/server'
import { accountModuleEnabled } from '@/lib/modules-server'
import { applyAgentTemplate } from '@/lib/onboarding/apply-template'
import type { PlanStatus } from '@/lib/plans/types'

import type { BusinessType } from './business-types'

export const MIN_PASSWORD_LENGTH = 8
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function normalizeEmail(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : ''
}

export function cleanText(raw: unknown, max = 120): string {
  return typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ').slice(0, max) : ''
}

/** End of the business day `days` days from today (a trial's expiry). Pure. */
export function trialExpiry(days: number, now: Date = new Date()): string {
  return endOfBusinessDay(addDaysISO(businessToday(now), days)).toISOString()
}

/** A readable random password for a new client (no look-alike characters). */
export function generatePassword(length = 12): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789'
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  let out = ''
  for (const b of bytes) out += alphabet[b % alphabet.length]
  return out
}

export interface ProvisionInput {
  userId: string
  accountName: string
  businessType: BusinessType | null
  planId: string
  status: PlanStatus
  /** ISO instant, or null for no date. */
  expiresAt: string | null
}

export type ProvisionResult =
  | { ok: true; accountId: string }
  | { ok: false; error: string }

/** Find the account the signup trigger made for this user. */
async function findOwnAccount(db: SupabaseClient, userId: string): Promise<string | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data } = await db
      .from('accounts')
      .select('id')
      .eq('owner_user_id', userId)
      .maybeSingle()
    if (data?.id) return data.id as string
    await new Promise((r) => setTimeout(r, 300))
  }
  return null
}

/** Delete a user created by a provisioning that failed. Best-effort. */
export async function discardUser(db: SupabaseClient, userId: string): Promise<void> {
  // accounts.owner_user_id is ON DELETE RESTRICT, so the account goes first
  // (its profile and data cascade with it).
  const { error: accErr } = await db.from('accounts').delete().eq('owner_user_id', userId)
  if (accErr) console.error('[provision] account cleanup failed:', accErr.message)
  const { error } = await db.auth.admin.deleteUser(userId)
  if (error) console.error('[provision] user cleanup failed:', error.message)
}

export async function provisionAccount(
  db: SupabaseClient,
  input: ProvisionInput,
): Promise<ProvisionResult> {
  const accountId = await findOwnAccount(db, input.userId)
  if (!accountId) {
    await discardUser(db, input.userId)
    return { ok: false, error: 'account_not_created' }
  }

  const update: Record<string, unknown> = {
    name: input.accountName,
    plan_id: input.planId,
    plan_status: input.status,
    plan_expires_at: input.expiresAt,
    business_type: input.businessType,
    onboarding_completed_at: null,
  }
  let { data, error } = await db.from('accounts').update(update).eq('id', accountId).select('id')
  if (error && isMissingSchema(error.code)) {
    // Before migration 088: no business type / onboarding columns.
    delete update.business_type
    delete update.onboarding_completed_at
    ;({ data, error } = await db.from('accounts').update(update).eq('id', accountId).select('id'))
  }
  if (error || !data || data.length === 0) {
    console.error('[provision] account update failed:', error?.message ?? 'no rows')
    await discardUser(db, input.userId)
    return { ok: false, error: 'account_update_failed' }
  }

  await syncAccountModules(db, accountId)
  clearPlanCache(accountId)
  await applyTemplateOnCreate(db, accountId, input)
  return { ok: true, accountId }
}

/** The new account's agent starts from its business type's template. */
async function applyTemplateOnCreate(db: SupabaseClient, accountId: string, input: ProvisionInput): Promise<void> {
  try {
    if (!(await accountModuleEnabled(db, accountId, 'agent_templates'))) return
    const result = await applyAgentTemplate(db, accountId, {
      type: input.businessType ?? 'general',
      businessName: input.accountName,
      userId: input.userId,
      mode: 'auto',
    })
    if (!result.ok) console.error('[provision] agent template not applied:', result.code)
  } catch (err) {
    console.error('[provision] agent template failed:', err)
  }
}
