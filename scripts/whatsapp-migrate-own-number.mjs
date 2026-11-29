#!/usr/bin/env node
// ============================================================
// Move the platform's own WhatsApp number onto the platform's Meta app
// ("Agentes Sin Límite", META_APP_ID) with a system-user token, WITHOUT
// re-registering the number (no PIN, no downtime, same phone_number_id,
// same history). See docs/meta-app-review/WHATSAPP_MIGRACION.md.
//
// What it does:
//   1. Checks that WHATSAPP_DIRECT_SYSTEM_TOKEN belongs to META_APP_ID,
//      never expires and has the two WhatsApp permissions.
//   2. Reads the number (status, platform, quality) and the apps
//      subscribed to the WABA.
//   3. With --confirm only: POST /{waba-id}/subscribed_apps with that
//      token, so the WABA's webhooks go to the platform's app.
//   4. Reads the subscribed apps again and says whether META_APP_ID is
//      in the list.
//   5. If NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are set,
//      checks (read-only) that a whatsapp_config row holds that number.
//
// Without --confirm it only reads (steps 1, 2, 4, 5). It never prints a
// token or a secret, never registers or deregisters the number and never
// writes to the database.
//
// Usage (from the repo root, on a workstation):
//   META_APP_ID=611267878454401 META_APP_SECRET=... \
//   WHATSAPP_DIRECT_SYSTEM_TOKEN=... \
//   WHATSAPP_DIRECT_PHONE_NUMBER_ID=... WHATSAPP_DIRECT_WABA_ID=... \
//   node scripts/whatsapp-migrate-own-number.mjs            # check only
//   node scripts/whatsapp-migrate-own-number.mjs --confirm  # subscribe
// ============================================================

const GRAPH_VERSION = (() => {
  const raw = process.env.WHATSAPP_GRAPH_VERSION?.trim() || process.env.META_GRAPH_VERSION?.trim()
  const m = raw ? /^v?(\d{1,3})(?:\.(\d{1,2}))?$/.exec(raw) : null
  return m ? `v${m[1]}.${m[2] ?? '0'}` : 'v27.0'
})()
const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`
const REQUIRED_SCOPES = ['whatsapp_business_management', 'whatsapp_business_messaging']

const confirm = process.argv.includes('--confirm')

function fail(message) {
  console.error(`✖ ${message}`)
  process.exit(1)
}

function env(name, { required = true } = {}) {
  const value = process.env[name]?.trim()
  if (required && !value) fail(`${name} is not set.`)
  return value || undefined
}

/** Graph call that never echoes the token, even inside an error. */
async function graph(path, { token, method = 'GET', params = {} } = {}) {
  const url = new URL(`${GRAPH}/${path}`)
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
  const res = await fetch(url, { method, headers: token ? { Authorization: `Bearer ${token}` } : {} })
  let body = {}
  try {
    body = await res.json()
  } catch {
    /* empty body */
  }
  if (!res.ok || body.error) {
    const e = body.error ?? {}
    throw new Error(`${method} ${path} → ${res.status} ${e.code ?? ''} ${e.message ?? 'error'}`.trim())
  }
  return body
}

const appId = env('META_APP_ID')
const appSecret = env('META_APP_SECRET')
const token = env('WHATSAPP_DIRECT_SYSTEM_TOKEN')
const phoneNumberId = env('WHATSAPP_DIRECT_PHONE_NUMBER_ID')
const wabaId = env('WHATSAPP_DIRECT_WABA_ID')

console.log(`Graph ${GRAPH_VERSION} · app ${appId} · number ${phoneNumberId} · WABA ${wabaId}`)
console.log(confirm ? 'Mode: --confirm (will subscribe the app to the WABA)' : 'Mode: check only (pass --confirm to subscribe)')

// 1. The token.
const debug = await graph('debug_token', {
  token: `${appId}|${appSecret}`,
  params: { input_token: token },
}).catch((e) => fail(`Could not inspect the token: ${e.message}`))
const info = debug.data ?? {}
if (!info.is_valid) fail('WHATSAPP_DIRECT_SYSTEM_TOKEN is not valid.')
if (String(info.app_id) !== appId) fail(`The token belongs to app ${info.app_id}, not META_APP_ID ${appId}.`)
const missing = REQUIRED_SCOPES.filter((s) => !(info.scopes ?? []).includes(s))
if (missing.length) fail(`The token lacks: ${missing.join(', ')}.`)
console.log(`✔ Token: app ${info.app_id}, type ${info.type ?? '?'}, ${info.expires_at === 0 ? 'never expires' : `expires ${new Date(info.expires_at * 1000).toISOString()}`}`)
if (info.type && info.type !== 'SYSTEM_USER') console.warn('⚠ The token is not a system-user token; it may expire.')
if (info.expires_at && info.expires_at !== 0) console.warn('⚠ The token expires. Generate a non-expiring system-user token.')

// 2. The number and the WABA.
const phone = await graph(phoneNumberId, {
  token,
  params: { fields: 'display_phone_number,verified_name,status,platform_type,quality_rating,is_on_biz_app' },
}).catch((e) => fail(`Could not read the number: ${e.message}`))
console.log(
  `✔ Number ${phone.display_phone_number} (${phone.verified_name}): status ${phone.status}, platform ${phone.platform_type}, quality ${phone.quality_rating}${phone.is_on_biz_app ? ', Coexistence' : ''}`,
)
const numbers = await graph(`${wabaId}/phone_numbers`, { token, params: { fields: 'id' } }).catch((e) =>
  fail(`Could not read the WABA's numbers: ${e.message}`),
)
if (!(numbers.data ?? []).some((n) => n.id === phoneNumberId)) {
  fail('WHATSAPP_DIRECT_PHONE_NUMBER_ID is not a number of WHATSAPP_DIRECT_WABA_ID.')
}

async function subscribedApps() {
  const subs = await graph(`${wabaId}/subscribed_apps`, { token })
  return (subs.data ?? []).map((a) => ({
    id: String(a.whatsapp_business_api_data?.id ?? ''),
    name: a.whatsapp_business_api_data?.name ?? '',
  }))
}

const before = await subscribedApps().catch((e) => fail(`Could not read the subscribed apps: ${e.message}`))
console.log(`  Subscribed before: ${before.map((a) => `${a.id} ${a.name}`).join(', ') || '(none)'}`)

// 3. Subscribe.
if (confirm) {
  await graph(`${wabaId}/subscribed_apps`, { token, method: 'POST' }).catch((e) => fail(`Subscribing failed: ${e.message}`))
  console.log('✔ POST subscribed_apps OK')
}

// 4. Verify.
const after = await subscribedApps().catch((e) => fail(`Could not read the subscribed apps: ${e.message}`))
const ours = after.some((a) => a.id === appId)
console.log(`  Subscribed now: ${after.map((a) => `${a.id} ${a.name}`).join(', ') || '(none)'}`)
console.log(ours ? `✔ META_APP_ID ${appId} receives this WABA's webhooks.` : `✖ META_APP_ID ${appId} is NOT subscribed yet${confirm ? '' : ' (run with --confirm)'}.`)
const others = after.filter((a) => a.id !== appId)
if (others.length) {
  console.log(`  Other apps still subscribed: ${others.map((a) => a.id).join(', ')}. Remove them from the old app once the new one works (see WHATSAPP_MIGRACION.md).`)
}

// 5. The CRM row (read-only).
const supabaseUrl = env('NEXT_PUBLIC_SUPABASE_URL', { required: false })
const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY', { required: false })
if (supabaseUrl && serviceKey) {
  const { createClient } = await import('@supabase/supabase-js')
  const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
  const { data, error } = await db
    .from('whatsapp_config')
    .select('account_id, waba_id, connected')
    .eq('phone_number_id', phoneNumberId)
  if (error) console.warn(`⚠ Could not read whatsapp_config: ${error.message}`)
  else if (!data?.length) console.warn('⚠ No whatsapp_config row holds this number: connect it once in Configuración → WhatsApp.')
  else {
    const row = data[0]
    console.log(`✔ CRM row: account ${row.account_id}, connected ${row.connected}${row.waba_id === wabaId ? '' : ` (⚠ its WABA is ${row.waba_id})`}`)
  }
}

if (!ours) process.exit(2)
console.log('Done. Set WHATSAPP_DIRECT_* in the deployment to use this token (see WHATSAPP_MIGRACION.md).')
