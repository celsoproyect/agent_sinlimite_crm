// ============================================================
// /api/super-admin/addons/[id]  (super admin only, migration 090)
//
//   PATCH  edit the add-on. The accounts that have it get its new
//          modules right away. A new price only applies to the next
//          time it is given: each client keeps the price it was sold at
//          (remove and add it again to change one client's price).
//   DELETE remove it; refused with 409 `addon_in_use` while an account
//          has it (deactivate it instead, so nobody new can get it).
// ============================================================

import { NextResponse } from 'next/server'

import { requireSuperAdmin, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/super-admin/admin-client'
import { ADDON_COLUMNS, normalizeAddon, parseAddonInput } from '@/lib/plans/addons'
import { clearAddonCache, clearPlanCache, syncAccountModules } from '@/lib/plans/server'

type Params = { params: Promise<{ id: string }> }

async function accountsWith(addonId: string): Promise<string[]> {
  const { data } = await supabaseAdmin()
    .from('account_extras')
    .select('account_id')
    .eq('addon_id', addonId)
  return [...new Set(((data ?? []) as { account_id: string }[]).map((r) => r.account_id))]
}

export async function PATCH(request: Request, { params }: Params) {
  try {
    await requireSuperAdmin()
    const { id } = await params
    const parsed = parseAddonInput(await request.json().catch(() => null))
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })

    const admin = supabaseAdmin()
    const { data, error } = await admin
      .from('plan_addons')
      .update({ ...parsed.value, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select(ADDON_COLUMNS)
    if (error) {
      console.error('[PATCH /api/super-admin/addons/:id] error:', error)
      return NextResponse.json({ error: 'Failed to save the add-on' }, { status: 500 })
    }
    if (!data || data.length === 0) {
      return NextResponse.json({ error: 'Add-on not found' }, { status: 404 })
    }

    clearAddonCache()
    clearPlanCache()
    for (const accountId of await accountsWith(id)) await syncAccountModules(admin, accountId)
    return NextResponse.json({ addon: normalizeAddon(data[0] as Record<string, unknown>) })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function DELETE(_request: Request, { params }: Params) {
  try {
    await requireSuperAdmin()
    const { id } = await params
    const using = await accountsWith(id)
    if (using.length > 0) {
      return NextResponse.json(
        { error: 'Some accounts have this add-on', code: 'addon_in_use', count: using.length },
        { status: 409 },
      )
    }
    const { data, error } = await supabaseAdmin().from('plan_addons').delete().eq('id', id).select('id')
    if (error) {
      console.error('[DELETE /api/super-admin/addons/:id] error:', error)
      return NextResponse.json({ error: 'Failed to delete the add-on' }, { status: 500 })
    }
    if (!data || data.length === 0) {
      return NextResponse.json({ error: 'Add-on not found' }, { status: 404 })
    }
    clearAddonCache()
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
