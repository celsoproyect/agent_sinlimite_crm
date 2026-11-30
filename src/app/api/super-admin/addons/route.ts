// ============================================================
// /api/super-admin/addons  (super admin only, migration 090)
//
//   GET   the add-on catalog, with how many accounts have each one
//         (`migrated: false` before 090)
//   POST  create an add-on { name, description?, modules[], price,
//         currency, is_sector, is_active, show_on_website, sort_order }
// ============================================================

import { NextResponse } from 'next/server'

import { requireSuperAdmin, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/super-admin/admin-client'
import { ADDON_COLUMNS, normalizeAddon, parseAddonInput, sortAddons } from '@/lib/plans/addons'
import { clearAddonCache, isMissingSchema } from '@/lib/plans/server'

export async function GET() {
  try {
    await requireSuperAdmin()
    const admin = supabaseAdmin()
    const { data, error } = await admin.from('plan_addons').select(ADDON_COLUMNS)
    if (error) {
      if (isMissingSchema(error.code)) return NextResponse.json({ addons: [], migrated: false })
      console.error('[GET /api/super-admin/addons] error:', error)
      return NextResponse.json({ error: 'Failed to load add-ons' }, { status: 500 })
    }

    const counts = new Map<string, Set<string>>()
    const { data: extras } = await admin
      .from('account_extras')
      .select('account_id, addon_id')
      .not('addon_id', 'is', null)
    for (const e of (extras ?? []) as { account_id: string; addon_id: string }[]) {
      const set = counts.get(e.addon_id) ?? new Set<string>()
      set.add(e.account_id)
      counts.set(e.addon_id, set)
    }

    return NextResponse.json({
      migrated: true,
      addons: sortAddons(((data ?? []) as Record<string, unknown>[]).map(normalizeAddon)).map(
        (a) => ({ ...a, account_count: counts.get(a.id)?.size ?? 0 }),
      ),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function POST(request: Request) {
  try {
    await requireSuperAdmin()
    const parsed = parseAddonInput(await request.json().catch(() => null))
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const { data, error } = await supabaseAdmin()
      .from('plan_addons')
      .insert(parsed.value)
      .select(ADDON_COLUMNS)
      .single()
    if (error) {
      if (isMissingSchema(error.code)) {
        return NextResponse.json(
          { error: 'Migration 090 has not run', code: 'addons_not_migrated' },
          { status: 503 },
        )
      }
      console.error('[POST /api/super-admin/addons] error:', error)
      return NextResponse.json({ error: 'Failed to create the add-on' }, { status: 500 })
    }
    clearAddonCache()
    return NextResponse.json({ addon: normalizeAddon(data as Record<string, unknown>) })
  } catch (err) {
    return toErrorResponse(err)
  }
}
