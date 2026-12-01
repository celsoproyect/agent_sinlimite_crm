// ============================================================
// Togglable sidebar modules — account-level feature flags.
//
// A super admin can enable/disable each of these per account
// (accounts.enabled_modules JSONB, migration 048). Absence of a
// key means enabled — every account is fully-featured until a
// super admin explicitly flips one off.
//
// `dashboard` and `settings` are intentionally excluded: they're
// baseline navigation, not optional features, so they never appear
// in the super-admin toggle UI and are never gated on a page.
//
// Page modules must match the sidebar's `navSections[].items` hrefs
// (src/components/layout/sidebar.tsx), minus the leading slash — the
// sidebar filter and each page's `useModuleGate` call both key off this
// list. Feature modules (`ai_messages`, `telegram`, `widget_booking`,
// `google_calendar`, `clinic`) have no menu entry: their UI hides itself and the
// server checks them with `accountModuleEnabled` (modules-server.ts).
// `telegram` covers everything Telegram: handoff and lead alerts, the
// owner assistant and the weekly summary. `clinic` adds doctors with
// specialties, each with their own agenda (Agenda → Doctores).
// `restaurant` (/restaurant: tables, reservations, waitlist) and `events`
// (/events: halls, packages, event requests) are page modules that start
// OFF (DEFAULT_OFF_MODULES): most businesses don't need them, so they're
// only on once a super admin switches them on. `waitlist` is a feature
// module on top of `restaurant`. `leads` (/leads) lists every deal across
// pipelines and the raw web form submissions (migration 070).
// `web_push` sends handoff alerts as Web Push notifications to the
// owners'/admins' phones (Notificaciones page).
// `ai_qualification` makes the agent ask the name first, prequalify
// every lead (`save_qualification`, migration 075) and sell
// consultatively.
// `auto_assign` hands chats to the team automatically (round robin,
// sequence or least busy) when the AI passes a customer to a person,
// moves them on when nobody answers in time, and keeps one person per
// chat (migration 076, Configuración → Miembros del equipo).
// `properties` (/properties) is the real estate module (migration 077):
// the property inventory the AI searches by zone, budget, rooms and
// amenities, and visits booked with each property's advisor (the
// professionals, managed on that page). Starts OFF.
// `instagram` connects an Instagram professional account (migration 078,
// Canales → Instagram): its DMs land in the inbox and the AI agent,
// flows and automations answer them. Starts OFF.
// Its page /instagram holds the posts, keyword rules and comment log.
// `instagram_comments` (on top of it) answers comments that match a
// keyword rule with a public reply and a private DM (migration 079).
// Migration 082 adds, each switchable (on by default under `instagram`):
//   `instagram_ai_comments` the AI classifies comments no rule caught and
//     answers, thanks, alerts or hides them (Instagram → IA y automatización),
//   `instagram_offers` an offer per post the DM agent knows about,
//   `instagram_engagement` rules on story replies and DMs, "follow me to
//     get it", story-mention thanks, ice breakers and the fixed menu,
//   `instagram_reports` the Resultados tab (comments → DMs → leads → sales).
// `instagram_links` (migration 083): campaign links and QR codes
//   (ig.me/m/<account>?ref=CODE through <site>/go/<slug>), each running a
//   welcome, a rule, an automation or the AI, with clicks → chats → sales.
// `messenger` (migration 085, off by default): a Facebook Page's Messenger
//   chats in the inbox (Facebook Login for Business, Canales → Facebook
//   Messenger), answered by the AI agent, flows, automations and the team.
// `facebook_comments` (migration 086, off by default, needs `messenger`):
//   the /instagram keyword rules also answer comments on the Page's posts
//   with one Messenger private reply (button → content after the tap) and
//   an optional public reply per rule.
// `whatsapp_embedded_signup` (migration 087, off by default): Canales →
//   WhatsApp gets "Conectar WhatsApp" (Meta Embedded Signup v4, new number
//   or Coexistence with the WhatsApp Business app). The manual connection
//   in Configuración → WhatsApp keeps working either way.
// `onboarding` (migration 088, on by default): a new account's owner/admin
//   is sent from /dashboard to /onboarding (business name and type,
//   WhatsApp, first agent prompt, hours, team) until they finish or skip.
// `agent_templates` (migration 092 optional, on by default): every new
//   account gets its business type's agent prompt automatically (at
//   creation and when the type changes, while the prompt is untouched),
//   and Onboarding → Agente de IA fills the template's variables.
// ============================================================

export const MODULE_KEYS = [
  "inbox",
  "agenda",
  "notifications",
  "contacts",
  "pipelines",
  "leads",
  "broadcasts",
  "reports",
  "ai_messages",
  "telegram",
  "telegram_voice",
  "telegram_agenda",
  "instagram",
  "instagram_comments",
  "instagram_ai_comments",
  "instagram_offers",
  "instagram_engagement",
  "instagram_reports",
  "instagram_links",
  "messenger",
  "facebook_comments",
  "whatsapp_embedded_signup",
  "onboarding",
  "agent_templates",
  "widget_booking",
  "google_calendar",
  "web_push",
  "ai_qualification",
  "auto_assign",
  "clinic",
  "restaurant",
  "events",
  "properties",
  "waitlist",
  "automations",
  "flows",
  "agents",
  "catalog",
  "channels",
] as const;

export type ModuleKey = (typeof MODULE_KEYS)[number];

export function isModuleKey(value: string): value is ModuleKey {
  return (MODULE_KEYS as readonly string[]).includes(value);
}

/** Shape of `accounts.enabled_modules`. */
export type EnabledModules = Partial<Record<ModuleKey, boolean>>;

/** Modules that are off until a super admin switches them on. */
export const DEFAULT_OFF_MODULES: ReadonlySet<ModuleKey> = new Set<ModuleKey>([
  "restaurant",
  "events",
  "properties",
  "instagram",
  "messenger",
  "facebook_comments",
  "whatsapp_embedded_signup",
]);

/** Missing key = enabled, except for DEFAULT_OFF_MODULES, which need an
 *  explicit `true`. */
export function isModuleEnabled(
  enabledModules: EnabledModules | null | undefined,
  key: ModuleKey,
): boolean {
  if (DEFAULT_OFF_MODULES.has(key)) return enabledModules?.[key] === true;
  return enabledModules?.[key] !== false;
}

/** Facebook Page comment rules: `facebook_comments` on top of `messenger` (086). */
export function facebookCommentsOn(enabledModules: EnabledModules | null | undefined): boolean {
  return isModuleEnabled(enabledModules, "messenger") && isModuleEnabled(enabledModules, "facebook_comments");
}

/**
 * Whether the /instagram page (posts, keyword rules, comments log) opens:
 * with Instagram, or with Facebook Page comments only (then it shows the
 * Facebook posts and rules, without the Instagram-only tabs).
 */
export function commentRulesPageOn(enabledModules: EnabledModules | null | undefined): boolean {
  return isModuleEnabled(enabledModules, "instagram") || facebookCommentsOn(enabledModules);
}
