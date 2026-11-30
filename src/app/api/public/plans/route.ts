// ============================================================
// GET /api/public/plans — the plans the public website shows
// (agentesinlimite.com, section "Precios"). No auth, any origin.
//
// Active plans with `show_on_website` (migration 089), in the Super admin
// order, with only their marketing fields (src/lib/plans/public.ts).
// Before 089 (or 074) it answers no plans, so the website keeps its
// hand-written prices instead of drawing cards without their texts.
// Since 090 it also answers the active add-ons marked for the website
// ("Restaurante +$29/mes") and each plan's included sector modules; before
// 090 `addons` is [] and the website keeps its hand-written add-on cards.
// While PUBLISH_PRICES is false nothing here carries a price.
// Kept in memory for a minute: every page view of the website asks.
// ============================================================

import { NextResponse } from 'next/server'

import { supabaseAdmin } from '@/lib/super-admin/admin-client'
import {
  PLAN_COLUMNS,
  PLAN_SECTOR_COLUMN,
  isMissingSchema,
  normalizePlan,
} from '@/lib/plans/server'
import {
  PLAN_WEBSITE_COLUMNS,
  normalizePlanWebsite,
  websiteAddons,
  websitePlans,
  withoutPrices,
  type PublicAddon,
  type PublicPlan,
} from '@/lib/plans/public'
import { ADDON_COLUMNS, normalizeAddon } from '@/lib/plans/addons'
import { PUBLISH_PRICES } from '@/lib/plans/types'

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
}

const CACHE_MS = 60_000
interface PublicBody {
  plans: PublicPlan[]
  addons: PublicAddon[]
  migrated: boolean
}
let cached: { at: number; body: PublicBody } | null = null

async function loadPublicPlans(): Promise<PublicBody> {
  const db = supabaseAdmin()
  // With the 090 column first, then without it (sector count = 0).
  const query = async (columns: string) => {
    const res = await db.from('plans').select(columns).eq('is_active', true)
    return { data: res.data as unknown, error: res.error }
  }
  let { data, error } = await query(`${PLAN_COLUMNS}, ${PLAN_WEBSITE_COLUMNS}, ${PLAN_SECTOR_COLUMN}`)
  if (error && isMissingSchema(error.code)) {
    ;({ data, error } = await query(`${PLAN_COLUMNS}, ${PLAN_WEBSITE_COLUMNS}`))
  }
  if (error) {
    if (!isMissingSchema(error.code)) throw error
    return { plans: [], addons: [], migrated: false }
  }
  const rows = ((data ?? []) as Record<string, unknown>[]).map((row) => ({
    ...normalizePlan(row),
    ...normalizePlanWebsite(row),
  }))
  const body = { plans: websitePlans(rows), addons: await loadPublicAddons(db), migrated: true }
  // Quote mode: the cards go out without prices (PUBLISH_PRICES).
  return PUBLISH_PRICES ? body : withoutPrices(body)
}

/** Add-ons for the website; [] before 090 or on any error (never fatal). */
async function loadPublicAddons(db: ReturnType<typeof supabaseAdmin>): Promise<PublicAddon[]> {
  const { data, error } = await db.from('plan_addons').select(ADDON_COLUMNS).eq('is_active', true)
  if (error) {
    if (!isMissingSchema(error.code)) console.error('[GET /api/public/plans] add-ons:', error)
    return []
  }
  return websiteAddons(((data ?? []) as unknown as Record<string, unknown>[]).map(normalizeAddon))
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
      { plans: [], addons: [], error: 'Failed to load plans' },
      { status: 500, headers: CORS_HEADERS },
    )
  }
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS })
}
