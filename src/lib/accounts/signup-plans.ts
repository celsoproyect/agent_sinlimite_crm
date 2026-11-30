// The plans a visitor can pick on the public signup (the website's
// "Contratar plan" buttons link to /signup?plan=<name>). Pure and
// client-safe: the signup page and /api/auth/signup both use it.

export interface SignupPlan {
  id: string
  name: string
  /** Absent while prices are hidden (PUBLISH_PRICES): the plan is quoted. */
  price?: number
  currency?: string
  billing_interval: string
}

/** Lowercase, no accents or spaces: "Profesional" → "profesional". Pure. */
export function planSlug(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

/**
 * The plan a `?plan=` link asks for, by id or by name ("inicial",
 * "Profesional"), or null. Pure.
 */
export function pickSignupPlan(plans: SignupPlan[], wanted: unknown): SignupPlan | null {
  if (typeof wanted !== 'string' || !wanted.trim()) return null
  const key = wanted.trim()
  return plans.find((p) => p.id === key) ?? plans.find((p) => planSlug(p.name) === planSlug(key)) ?? null
}
