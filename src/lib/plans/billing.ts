// ============================================================
// What one client pays (migration 090) — pure, shared by the server and
// the browser. The bill is the plan's price plus every active extra with
// a price (add-on modules, or extra resources sold by the super admin),
// each one per month while it lasts. Extras without a price are gifts and
// are left out. Totals are grouped by currency and interval, so a yearly
// plan with monthly add-ons reads "$999 / año + $29 / mes".
// This is what the payment gateway will charge.
// ============================================================

import { activeExtras } from './limits'
import type { AccountExtra, BillingInterval, Plan, PlanAddon } from './types'

export interface BillingLine {
  kind: 'plan' | 'extra'
  /** The plan's name, or the add-on's name (null for a resource extra). */
  name: string | null
  /** The extra this line bills (kind = 'extra'). */
  extra_id?: string
  amount: number
  currency: string
  interval: BillingInterval
}

export interface BillingTotal {
  currency: string
  interval: BillingInterval
  amount: number
}

export interface AccountBilling {
  lines: BillingLine[]
  totals: BillingTotal[]
}

const round = (n: number) => Math.round(n * 100) / 100

export function accountBilling(
  plan: Pick<Plan, 'name' | 'price' | 'currency' | 'billing_interval'> | null,
  extras: AccountExtra[],
  addons: Pick<PlanAddon, 'id' | 'name' | 'currency'>[] = [],
  now: Date = new Date(),
): AccountBilling {
  const lines: BillingLine[] = []
  if (plan) {
    lines.push({
      kind: 'plan',
      name: plan.name,
      amount: round(plan.price),
      currency: plan.currency,
      interval: plan.billing_interval,
    })
  }
  const byId = new Map(addons.map((a) => [a.id, a]))
  for (const e of activeExtras(extras, now)) {
    // No price = a gift; $0 (e.g. a grandfathered sector module) adds nothing.
    if (e.price === null || e.price === undefined || Number(e.price) <= 0) continue
    const addon = e.addon_id ? byId.get(e.addon_id) : undefined
    lines.push({
      kind: 'extra',
      name: addon?.name ?? null,
      extra_id: e.id,
      amount: round(Number(e.price)),
      currency: e.currency || addon?.currency || plan?.currency || 'USD',
      interval: 'month',
    })
  }

  const totals: BillingTotal[] = []
  for (const line of lines) {
    const hit = totals.find((t) => t.currency === line.currency && t.interval === line.interval)
    if (hit) hit.amount = round(hit.amount + line.amount)
    else totals.push({ currency: line.currency, interval: line.interval, amount: line.amount })
  }
  return { lines, totals }
}
