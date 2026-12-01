-- ============================================================
-- 092_agent_templates.sql
--
-- Agent templates per business type (module `agent_templates`,
-- src/lib/onboarding/agent-templates.ts). Every new account gets its
-- business type's agent prompt automatically; the owner fills its
-- variables (agent name, products and services, policies, FAQ…) in
-- Onboarding → Agente de IA.
--
-- ai_configs.agent_template keeps what the prompt was rendered from:
--   { "type": "clinic", "version": 1, "business_name": "…",
--     "answers": { "agent_name": "…", "offerings": "…", … } }
-- so the onboarding form comes back prefilled, and a change of business
-- type or name re-renders the prompt only while the owner hasn't edited
-- it by hand.
--
-- Optional: before this runs, templates still apply; only the answers
-- aren't remembered. Idempotent.
-- ============================================================

ALTER TABLE public.ai_configs
  ADD COLUMN IF NOT EXISTS agent_template jsonb;

COMMENT ON COLUMN public.ai_configs.agent_template IS
  'Agent template the prompt was rendered from: {type, version, business_name, answers}. NULL = hand-written prompt or none.';
