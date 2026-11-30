// ============================================================
// POST /api/super-admin/accounts/[id]/extras  (super admin only, 074)
//
// Adds a resource, a module or a catalog add-on to one account on top of
// its plan:
//   { resource: ai_replies… | module | addon, quantity | module_key |
//     addon_id, duration: permanent | month | until, until?: YYYY-MM-DD,
//     note?, price?, currency? }
// `price` (migration 090) is what the client pays for it each month while
// it lasts; an add-on takes the catalog price when none is typed. Before
// 090 add-ons are refused (503) and resource/module extras are saved
// without a price (`price_saved: false`).
// ============================================================

import { NextResponse } from 'next/server'

import { requireSuperAdmin, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/super-admin/admin-client'
import { parseExtraInput } from '@/lib/plans/parse'
import {
  clearPlanCache,
  isMissingSchema,
  loadAddons,
  normalizeExtra,
  syncAccountModules,
} from '@/lib/plans/server'

type Params = { params: Promise<{ id: string }> }

const COLUMNS = 'id, resource, quantity, module_key, expires_at, note, created_at'

export async function POST(request: Request, { params }: Params) {
  try {
    const { userId } = await requireSuperAdmin()
    const { id } = await params
    const parsed = parseExtraInput(await request.json().catch(() => null))
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })

    const admin = supabaseAdmin()
    const value = { ...parsed.value }
    if (value.addon_id) {
      const addon = (await loadAddons(admin, { fresh: true })).find((a) => a.id === value.addon_id)
      if (!addon) {
        return NextResponse.json({ error: 'Add-on not found', code: 'addon_not_found' }, { status: 404 })
      }
      value.module_key = addon.modules[0]
      if (value.price === null) value.price = addon.price
      value.currency = value.currency ?? addon.currency
    }

    const { addon_id, price, currency, ...base } = value
    const row = { ...base, account_id: id, created_by: userId }
    const insert = (fields: object, columns: string) =>
      admin.from('account_extras').insert(fields).select(columns).single()

    let priceSaved = true
    let { data, error } = await insert(
      { ...row, addon_id, price, currency },
      `${COLUMNS}, addon_id, price, currency`,
    )
    if (error && isMissingSchema(error.code)) {
      if (addon_id) {
        return NextResponse.json(
          { error: 'Migration 090 has not run', code: 'addons_not_migrated' },
          { status: 503 },
        )
      }
      priceSaved = price === null
      ;({ data, error } = await insert(row, COLUMNS))
    }
    if (error) {
      if (isMissingSchema(error.code)) {
        return NextResponse.json(
          { error: 'Migration 074 has not run', code: 'plans_not_migrated' },
          { status: 503 },
        )
      }
      console.error('[POST /api/super-admin/accounts/:id/extras] error:', error)
      return NextResponse.json({ error: 'Failed to add the extra' }, { status: 500 })
    }

    await syncAccountModules(admin, id)
    clearPlanCache(id)
    return NextResponse.json({
      extra: normalizeExtra(data as unknown as Record<string, unknown>),
      price_saved: priceSaved,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
