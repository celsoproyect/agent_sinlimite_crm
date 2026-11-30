// ============================================================
// Defaults for an agent the start wizard creates (no ai_configs row yet).
//
// `auto_reply_max_per_conversation` is a lifetime count per conversation:
// when it is reached the AI hands the chat to the team (and "Reanudar IA"
// resets it). A qualifying/booking agent easily needs more than the
// column's maximum (20) in one long-lived WhatsApp chat, so new agents stay
// unlimited by default (as before); abuse is bounded by the widget's daily
// per-contact budget and the monthly plan cap.
//
// ONBOARDING_AI_MAX_REPLIES_PER_CONVERSATION opts in to a cap: 1-20
// (higher values clamp to 20). Blank, 0, off or anything else = unlimited.
// ============================================================

type Env = Record<string, string | undefined>

/** The column accepts 1..20 (migration 057); parseAgentSettings clamps to it. */
export const ONBOARDING_MAX_REPLIES_PER_CONVERSATION = 20

export function onboardingReplyCap(env: Env = process.env): number | null {
  const raw = env.ONBOARDING_AI_MAX_REPLIES_PER_CONVERSATION?.trim()
  if (!raw) return null
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1) return null
  return Math.min(n, ONBOARDING_MAX_REPLIES_PER_CONVERSATION)
}
