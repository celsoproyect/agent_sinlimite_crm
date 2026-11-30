// ============================================================
// Hard limits on what the AI agent can write into the agenda.
//
// Everything a customer dictates to the agent (service text, name,
// notes, phone) ends up in the owner's agenda, reminders and Google
// Calendar, so it is capped and cleaned on the server whatever the model
// sends: no links, no novels, phones as digits. The agent also can't
// flood the agenda: a contact (or a phone number) may hold at most a few
// upcoming AI-made bookings at once, across every kind (appointments,
// tables, events, visits). Bookings the team makes by hand are never
// touched by any of this.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { phoneDigits, phonesMatch } from './reference'

export const AI_BOOKING_MAX_SERVICE = 80
export const AI_BOOKING_MAX_NAME = 80
export const AI_BOOKING_MAX_NOTES = 300
export const AI_BOOKING_PHONE_MIN_DIGITS = 7
export const AI_BOOKING_PHONE_MAX_DIGITS = 15
/** Upcoming confirmed AI-made bookings one contact may hold. */
export const AI_BOOKING_MAX_UPCOMING_PER_CONTACT = 3
/** Upcoming confirmed AI-made bookings one phone number may hold. */
export const AI_BOOKING_MAX_UPCOMING_PER_PHONE = 3

// Scheme or www links, plus bare domains on the TLDs links usually come
// on ("bit.ly/x", "evil.com"). A plain "Dr. Pérez" never matches: the
// TLD list is explicit and a domain has no space after the dot.
const URL_PATTERN =
  /(?:\b[a-z][a-z0-9+.-]*:\/\/|\bwww\.)\S+|\b[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)*\.(?:com|net|org|info|biz|io|co|me|ly|link|app|xyz|site|online|shop|store|click|top|do|us|es|gl|gg|ru|cn|tk|ml|ga|cf|to|cc|tv|ws)\b(?:\/\S*)?/gi

/** Remove links from customer-dictated text. */
export function stripUrls(text: string): string {
  return text.replace(URL_PATTERN, ' ')
}

/** One line of customer-dictated text: control characters and line
 *  breaks become spaces, runs of spaces collapse, optionally links are
 *  removed, then it is cut to `max` characters. */
export function cleanBookingText(raw: unknown, max: number, opts: { stripLinks?: boolean } = {}): string {
  if (typeof raw !== 'string') return ''
  let text = raw.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
  if (opts.stripLinks) text = stripUrls(text)
  return text.replace(/\s+/g, ' ').trim().slice(0, max).trim()
}

/** A phone number as digits only, or '' when it isn't 7–15 digits
 *  (E.164 is at most 15). */
export function normalizeBookingPhone(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const digits = phoneDigits(raw)
  return digits.length >= AI_BOOKING_PHONE_MIN_DIGITS && digits.length <= AI_BOOKING_PHONE_MAX_DIGITS ? digits : ''
}

interface UpcomingAiRow {
  contact_id: string | null
  customer_phone?: string | null
  is_sample?: boolean | null
}

/** Pure counting part of `aiBookingCapError`, for tests. */
export function aiBookingCapMessage(
  rows: UpcomingAiRow[],
  args: { contactId?: string | null; customerPhone?: string | null },
): string | null {
  const real = rows.filter((r) => !r.is_sample)
  const byContact = args.contactId ? real.filter((r) => r.contact_id === args.contactId).length : 0
  const byPhone = args.customerPhone ? real.filter((r) => phonesMatch(r.customer_phone, args.customerPhone)).length : 0
  const n = Math.max(byContact, byPhone)
  if (byContact >= AI_BOOKING_MAX_UPCOMING_PER_CONTACT || byPhone >= AI_BOOKING_MAX_UPCOMING_PER_PHONE) {
    return `limit_reached: the customer already has ${n} upcoming bookings, the most that can be booked here. Do not book another one: offer to change (reschedule) or cancel one of them, or hand off to a person.`
  }
  return null
}

/**
 * Null when the agent may create one more booking for this contact and
 * phone, else the error to hand back to the model. Counts the account's
 * upcoming confirmed bookings made by the AI (`created_by` null), sample
 * rows excluded. Fails open: a lookup error never blocks a booking.
 */
export async function aiBookingCapError(
  db: SupabaseClient,
  args: { accountId: string; contactId?: string | null; customerPhone?: string | null },
): Promise<string | null> {
  try {
    const query = (columns: string) =>
      db
        .from('bookings')
        .select(columns)
        .eq('account_id', args.accountId)
        .eq('status', 'confirmed')
        .is('created_by', null)
        .gt('starts_at', new Date().toISOString())
        .limit(1000)
    // is_sample (068) and customer_phone (062) may not exist yet.
    let { data, error } = await query('contact_id, customer_phone, is_sample')
    if (error?.code === '42703') ({ data, error } = await query('contact_id, customer_phone'))
    if (error?.code === '42703') ({ data, error } = await query('contact_id'))
    if (error) {
      console.error('[ai booking] upcoming-bookings cap lookup failed:', error)
      return null
    }
    return aiBookingCapMessage((data ?? []) as unknown as UpcomingAiRow[], args)
  } catch (err) {
    console.error('[ai booking] upcoming-bookings cap lookup failed:', err)
    return null
  }
}
