#!/usr/bin/env node
// ============================================================
// Seed the Meta App Review demo account.
//
// Creates (or refreshes) the business "Demo Reviewer – Agentes Sin
// Límite" and its owner login, so Meta's reviewers can sign in to the CRM
// and test Instagram and Facebook Messenger with THEIR OWN test
// accounts. It never creates, connects or stores any Meta account,
// Page or token: the reviewer connects them from Canales.
//
// It writes to whatever Supabase project the env points at. This CRM's
// dev setup shares the production database, so it refuses to run
// unless you pass --confirm explicitly, and it only ever touches the
// demo account it creates (looked up by the reviewer's email).
//
// Usage (from the repo root, never inside the app container):
//   NEXT_PUBLIC_SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
//   META_REVIEWER_EMAIL=reviewer@agentesinlimite.com \
//   META_REVIEWER_PASSWORD='<a long random password>' \
//   node scripts/seed-meta-reviewer.mjs --confirm
//
// Idempotent: running it again resets the password, the name and the
// modules, and adds the sample contacts only if they are missing.
// ============================================================

import { createClient } from '@supabase/supabase-js'

const BUSINESS_NAME = 'Demo Reviewer – Agentes Sin Límite'
const REVIEWER_NAME = 'Meta Reviewer'

// What the reviewer needs on: the inbox and both Meta channels with
// their comment tools. Everything else keeps the platform default.
const MODULES = {
  inbox: true,
  contacts: true,
  channels: true,
  agents: true,
  automations: true,
  instagram: true,
  instagram_comments: true,
  instagram_ai_comments: true,
  instagram_engagement: true,
  instagram_reports: true,
  instagram_links: true,
  messenger: true,
  facebook_comments: true,
  whatsapp_embedded_signup: true,
}

// Clearly fake, marked is_sample so "Quitar ejemplos" removes them.
const SAMPLE_CONTACTS = [
  { name: 'Cliente de ejemplo 1', phone: '+18095550101', email: 'ejemplo1@example.com' },
  { name: 'Cliente de ejemplo 2', phone: '+18095550102', email: 'ejemplo2@example.com' },
]

function fail(message) {
  console.error(`✖ ${message}`)
  process.exit(1)
}

function env(name, { required = true } = {}) {
  const value = process.env[name]?.trim()
  if (required && !value) fail(`${name} is not set.`)
  return value
}

if (!process.argv.includes('--confirm')) {
  fail('Refusing to run without --confirm (it writes to the Supabase project in NEXT_PUBLIC_SUPABASE_URL).')
}
if (process.env.NODE_ENV === 'production' && process.env.HOSTNAME && process.env.PORT) {
  fail('This looks like the app container. Run it from a workstation, not from production.')
}

const url = env('NEXT_PUBLIC_SUPABASE_URL')
const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY')
const email = (env('META_REVIEWER_EMAIL', { required: false }) || 'reviewer@agentesinlimite.com').toLowerCase()
const password = env('META_REVIEWER_PASSWORD')
if (password.length < 12) fail('META_REVIEWER_PASSWORD must have at least 12 characters.')

const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })

async function findUserByEmail(target) {
  for (let page = 1; page <= 50; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 200 })
    if (error) fail(`Listing users failed: ${error.message}`)
    const hit = data.users.find((u) => u.email?.toLowerCase() === target)
    if (hit) return hit
    if (data.users.length < 200) return null
  }
  return null
}

async function ensureUser() {
  const existing = await findUserByEmail(email)
  if (existing) {
    const { error } = await db.auth.admin.updateUserById(existing.id, {
      password,
      email_confirm: true,
      user_metadata: { ...existing.user_metadata, full_name: REVIEWER_NAME },
    })
    if (error) fail(`Updating the reviewer failed: ${error.message}`)
    console.log(`• Reviewer user exists (${email}); password reset.`)
    return existing.id
  }
  // The handle_new_user trigger creates the account and the owner profile.
  const { data, error } = await db.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: REVIEWER_NAME },
  })
  if (error || !data.user) fail(`Creating the reviewer failed: ${error?.message ?? 'no user returned'}`)
  console.log(`• Reviewer user created (${email}).`)
  return data.user.id
}

async function accountOf(userId) {
  // The signup trigger runs in the same transaction, but retry briefly in case of replication lag.
  for (let i = 0; i < 5; i++) {
    const { data, error } = await db.from('profiles').select('account_id, account_role').eq('user_id', userId).maybeSingle()
    if (error) fail(`Reading the profile failed: ${error.message}`)
    if (data?.account_id) return data
    await new Promise((r) => setTimeout(r, 500))
  }
  fail('The reviewer has no account: the handle_new_user trigger did not run.')
}

async function configureAccount(accountId, ownerId) {
  const { data: account, error: readErr } = await db
    .from('accounts')
    .select('id, owner_user_id, enabled_modules')
    .eq('id', accountId)
    .maybeSingle()
  if (readErr || !account) fail(`Reading the account failed: ${readErr?.message ?? 'not found'}`)
  if (account.owner_user_id !== ownerId) fail('The reviewer is not the owner of that account; refusing to touch it.')

  // Since migration 088 a new account starts suspended until it gets a
  // plan; the reviewer's account runs active with no plan (no limits) and
  // skips the onboarding wizard.
  const update = {
    name: BUSINESS_NAME,
    enabled_modules: { ...(account.enabled_modules ?? {}), ...MODULES },
    plan_status: 'active',
    onboarding_completed_at: new Date().toISOString(),
  }
  let { data, error } = await db.from('accounts').update(update).eq('id', accountId).select('id')
  if (error?.code === '42703' || error?.code === 'PGRST204') {
    delete update.onboarding_completed_at
    ;({ data, error } = await db.from('accounts').update(update).eq('id', accountId).select('id'))
  }
  if (error || !data?.length) fail(`Updating the account failed: ${error?.message ?? '0 rows'}`)
  console.log(`• Account "${BUSINESS_NAME}" ready (${accountId}).`)
}

async function seedContacts(accountId, ownerId) {
  for (const c of SAMPLE_CONTACTS) {
    const { data: found } = await db
      .from('contacts')
      .select('id')
      .eq('account_id', accountId)
      .eq('phone', c.phone)
      .maybeSingle()
    if (found) continue
    let { error } = await db
      .from('contacts')
      .insert({ ...c, account_id: accountId, user_id: ownerId, is_sample: true })
    // Before migration 068 there is no is_sample column.
    if (error?.code === '42703' || error?.code === 'PGRST204') {
      ;({ error } = await db.from('contacts').insert({ ...c, account_id: accountId, user_id: ownerId }))
    }
    if (error) console.warn(`  ! Sample contact "${c.name}" not created: ${error.message}`)
  }
  console.log(`• Sample contacts checked (${SAMPLE_CONTACTS.length}).`)
}

const userId = await ensureUser()
const profile = await accountOf(userId)
if (profile.account_role !== 'owner') fail(`The reviewer is ${profile.account_role}, not owner; refusing to change that account.`)
await configureAccount(profile.account_id, userId)
await seedContacts(profile.account_id, userId)

console.log('\nDone. Give Meta these credentials in App Review → "Instructions for reviewers":')
console.log(`  URL:      https://app.crm.agentesinlimite.com/login`)
console.log(`  Email:    ${email}`)
console.log('  Password: (the value of META_REVIEWER_PASSWORD; never commit it)')
console.log('No Meta account was created or connected: the reviewer connects their test Instagram account and Page from Canales.')
