// Public signup settings (migration 088), in the platform_settings row.
// Server only: read with the service role.

import type { SupabaseClient } from '@supabase/supabase-js'

import { isMissingSchema } from '@/lib/plans/server'
import { PUBLISH_PRICES, TRIAL_DAYS } from '@/lib/plans/types'

import type { SignupPlan } from './signup-plans'

export { pickSignupPlan, planSlug, type SignupPlan } from './signup-plans'

export interface SignupSettings {
  /** False until migration 088 runs. */
  migrated: boolean
  enabled: boolean
  planId: string | null
  /** The trial plan's name, when it still exists and is active. */
  planName: string | null
  trialDays: number
}

export async function loadSignupSettings(db: SupabaseClient): Promise<SignupSettings> {
  const { data, error } = await db
    .from('platform_settings')
    .select('signup_enabled, signup_plan_id, signup_trial_days')
    .limit(1)
    .maybeSingle()
  if (error) {
    if (!isMissingSchema(error.code)) console.error('[signup] settings load failed:', error.message)
    return { migrated: false, enabled: false, planId: null, planName: null, trialDays: TRIAL_DAYS }
  }
  const row = (data ?? {}) as {
    signup_enabled?: boolean
    signup_plan_id?: string | null
    signup_trial_days?: number
  }
  const planId = row.signup_plan_id ?? null
  let planName: string | null = null
  if (planId) {
    const { data: plan } = await db
      .from('plans')
      .select('name, is_active')
      .eq('id', planId)
      .maybeSingle()
    if (plan && (plan as { is_active: boolean }).is_active) planName = (plan as { name: string }).name
  }
  return {
    migrated: true,
    enabled: row.signup_enabled === true,
    planId,
    planName,
    trialDays: Number(row.signup_trial_days ?? TRIAL_DAYS),
  }
}

/**
 * Signup is open when the switch is on AND it can give every new account
 * a plan. The captcha is checked whenever its keys are set
 * (captchaConfigured); without them the rate limits, the honeypot and the
 * confirmation email still apply, and Super admin → Registro says so.
 */
export function signupOpen(settings: SignupSettings): boolean {
  return settings.migrated && settings.enabled && settings.planName !== null
}

/** The active plans a visitor can pick at signup, cheapest first. */
export async function loadSignupPlans(db: SupabaseClient): Promise<SignupPlan[]> {
  const { data, error } = await db
    .from('plans')
    .select('id, name, price, currency, billing_interval')
    .eq('is_active', true)
    .order('sort_order', { ascending: true })
    .order('price', { ascending: true })
  if (error) {
    console.error('[signup] plans load failed:', error.message)
    return []
  }
  const plans = (data ?? []) as SignupPlan[]
  // Quote mode: the visitor never gets a price (PUBLISH_PRICES).
  return PUBLISH_PRICES
    ? plans
    : plans.map(({ id, name, billing_interval }) => ({ id, name, billing_interval }))
}
