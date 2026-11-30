// ============================================================
// /api/super-admin/plans  (super admin only, migration 074)
//
//   GET   every plan, with how many accounts are on each, plus its
//         website fields (migration 089; `website_migrated: false` before)
//   POST  create a plan (limits blank = unlimited). Before 089 the
//         website fields are dropped and `website_saved: false` comes back;
//         before 090 `sector_modules_included` is dropped.
// ============================================================

import { NextResponse } from 'next/server'

import { requireSuperAdmin, toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/super-admin/admin-client'
import { parsePlanInput, parsePlanWebsiteInput, withoutPlanAddonColumns } from '@/lib/plans/parse'
import {
  PLAN_COLUMNS,
  PLAN_SECTOR_COLUMN,
  isMissingSchema,
  normalizePlan,
  withSchemaFallback,
} from '@/lib/plans/server'
import { PLAN_WEBSITE_COLUMNS, normalizePlanWebsite } from '@/lib/plans/public'

export async function GET() {
  try {
    await requireSuperAdmin()
    const admin = supabaseAdmin()
    const query = (columns: string) =>
      admin
        .from('plans')
        .select(columns)
        .order('sort_order', { ascending: true })
        .order('price', { ascending: true })
    const { data, error, attempt } = await withSchemaFallback([
      () => query(`${PLAN_COLUMNS}, ${PLAN_WEBSITE_COLUMNS}, ${PLAN_SECTOR_COLUMN}`),
      () => query(`${PLAN_COLUMNS}, ${PLAN_WEBSITE_COLUMNS}`),
      () => query(PLAN_COLUMNS),
    ])
    if (error) {
      if (isMissingSchema(error.code)) {
        return NextResponse.json({ plans: [], migrated: false })
      }
      console.error('[GET /api/super-admin/plans] error:', error)
      return NextResponse.json({ error: 'Failed to load plans' }, { status: 500 })
    }

    const { data: accounts } = await admin.from('accounts').select('plan_id')
    const counts = new Map<string, number>()
    for (const a of (accounts ?? []) as { plan_id: string | null }[]) {
      if (a.plan_id) counts.set(a.plan_id, (counts.get(a.plan_id) ?? 0) + 1)
    }

    return NextResponse.json({
      migrated: true,
      website_migrated: attempt < 2,
      addons_migrated: attempt === 0,
      plans: ((data ?? []) as unknown as Record<string, unknown>[]).map((row) => ({
        ...normalizePlan(row),
        ...normalizePlanWebsite(row),
        account_count: counts.get(row.id as string) ?? 0,
      })),
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function POST(request: Request) {
  try {
    await requireSuperAdmin()
    const body = await request.json().catch(() => null)
    const parsed = parsePlanInput(body)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })

    const website = parsePlanWebsiteInput(body)
    const core = withoutPlanAddonColumns(parsed.value)
    const insert = (row: object) =>
      supabaseAdmin().from('plans').insert(row).select(PLAN_COLUMNS).single()
    const { data, error, attempt } = await withSchemaFallback([
      () => insert({ ...parsed.value, ...website }),
      () => insert({ ...core, ...website }),
      () => insert(core),
    ])
    if (error) {
      if (isMissingSchema(error.code)) {
        return NextResponse.json(
          { error: 'Migration 074 has not run', code: 'plans_not_migrated' },
          { status: 503 },
        )
      }
      console.error('[POST /api/super-admin/plans] error:', error)
      return NextResponse.json({ error: 'Failed to create plan' }, { status: 500 })
    }
    return NextResponse.json({
      plan: normalizePlan(data as Record<string, unknown>),
      website_saved: attempt < 2,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
