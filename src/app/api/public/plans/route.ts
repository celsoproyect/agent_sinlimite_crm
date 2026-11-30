// ============================================================
// GET /api/public/plans — the plans the public website shows
// (agentesinlimite.com, section "Precios"). No auth, any origin.
//
// Active plans with `show_on_website` (migration 089), in the Super admin
// order, with only their marketing fields (src/lib/plans/public.ts).
// Before 089 (or 074) it answers no plans, so the website keeps its
// hand-written prices instead of drawing cards without their texts.
// Kept in memory for a minute: every page view of the website asks.
// ============================================================

import { NextResponse } from 'next/server'

import { supabaseAdmin } from '@/lib/super-admin/admin-client'
import { PLAN_COLUMNS, isMissingSchema, normalizePlan } from '@/lib/plans/server'
import {
  PLAN_WEBSITE_COLUMNS,
  normalizePlanWebsite,
  websitePlans,
  type PublicPlan,
} from '@/lib/plans/public'

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
}

const CACHE_MS = 60_000
let cached: { at: number; body: { plans: PublicPlan[]; migrated: boolean } } | null = null

async function loadPublicPlans(): Promise<{ plans: PublicPlan[]; migrated: boolean }> {
  const { data, error } = await supabaseAdmin()
    .from('plans')
    .select(`${PLAN_COLUMNS}, ${PLAN_WEBSITE_COLUMNS}`)
    .eq('is_active', true)
  if (error) {
    if (!isMissingSchema(error.code)) throw error
    return { plans: [], migrated: false }
  }
  const rows = ((data ?? []) as unknown as Record<string, unknown>[]).map((row) => ({
    ...normalizePlan(row),
    ...normalizePlanWebsite(row),
  }))
  return { plans: websitePlans(rows), migrated: true }
}

export async function GET() {
  try {
    if (!cached || Date.now() - cached.at > CACHE_MS) {
      cached = { at: Date.now(), body: await loadPublicPlans() }
    }
    return NextResponse.json(cached.body, { headers: CORS_HEADERS })
  } catch (err) {
    console.error('[GET /api/public/plans] error:', err)
    return NextResponse.json(
      { plans: [], error: 'Failed to load plans' },
      { status: 500, headers: CORS_HEADERS },
    )
  }
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS })
}
