// ============================================================
// GET /api/account/plan  (any member, migration 074)
//
// The caller's plan for Configuración → Mi plan, the expiry banner and
// the suspended screen: plan, state, days left, limits, usage, active
// extras, the WhatsApp link to upgrade, what the client pays each month
// (plan + priced extras, migration 090) and the add-ons it can still ask
// for (active catalog add-ons whose modules it doesn't have yet).
// While PUBLISH_PRICES is false (plans are quoted per client) it answers
// no price at all: no plan or add-on price and no bill.
// ============================================================

import { NextResponse } from 'next/server'

import { getCurrentAccount, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/flows/admin-client'
import { addonRequestText } from '@/lib/plans/addons'
import { accountBilling } from '@/lib/plans/billing'
import { activeExtras } from '@/lib/plans/limits'
import { loadAddons, loadPlanSnapshot, loadUsage } from '@/lib/plans/server'
import { PUBLISH_PRICES, SALES_WHATSAPP, upgradeUrl } from '@/lib/plans/types'
import { isModuleEnabled, type EnabledModules } from '@/lib/modules'

export async function GET() {
  try {
    const { accountId } = await getCurrentAccount()
    const snapshot = await loadPlanSnapshot(accountId)
    const usage = snapshot.plan
      ? await loadUsage(supabaseAdmin(), accountId)
      : null
    const plan = snapshot.plan
    const addons = await loadAddons()
    const addonName = new Map(addons.map((a) => [a.id, a.name]))
    const extras = activeExtras(snapshot.extras)

    // Add-ons on offer: only accounts on a plan buy them.
    let available: typeof addons = []
    if (plan) {
      const { data } = await supabaseAdmin()
        .from('accounts')
        .select('enabled_modules')
        .eq('id', accountId)
        .maybeSingle()
      const enabled = ((data as { enabled_modules?: EnabledModules } | null)?.enabled_modules ??
        {}) as EnabledModules
      const owned = new Set(extras.map((e) => e.addon_id).filter(Boolean))
      available = addons.filter(
        (a) =>
          a.is_active &&
          !owned.has(a.id) &&
          !a.modules.every((key) => isModuleEnabled(enabled, key)),
      )
    }

    return NextResponse.json({
      migrated: snapshot.migrated,
      plan: plan
        ? {
            name: plan.name,
            description: plan.description,
            ...(PUBLISH_PRICES ? { price: plan.price, currency: plan.currency } : {}),
            billing_interval: plan.billing_interval,
          }
        : null,
      status: snapshot.status,
      state: snapshot.state.state,
      days_left: snapshot.state.daysLeft,
      suspends_at: snapshot.state.suspendsAt,
      expires_at: snapshot.expiresAt,
      // Signed up on a plan without free days: waiting for the first payment.
      pending_payment: snapshot.pendingPayment === true,
      limits: snapshot.limits,
      usage,
      extras: extras.map((e) => ({
        id: e.id,
        resource: e.resource,
        quantity: e.quantity,
        module_key: e.module_key,
        expires_at: e.expires_at,
        addon_name: e.addon_id ? (addonName.get(e.addon_id) ?? null) : null,
        ...(PUBLISH_PRICES ? { price: e.price ?? null, currency: e.currency ?? null } : {}),
      })),
      upgrade_url: upgradeUrl(snapshot.accountName, plan?.name ?? null),
      billing: PUBLISH_PRICES ? accountBilling(plan, snapshot.extras, addons) : null,
      available_addons: available.map((a) => ({
        id: a.id,
        name: a.name,
        description: a.description,
        ...(PUBLISH_PRICES ? { price: a.price, currency: a.currency } : {}),
        request_url: `https://wa.me/${SALES_WHATSAPP}?text=${encodeURIComponent(
          addonRequestText(snapshot.accountName, a.name),
        )}`,
      })),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
