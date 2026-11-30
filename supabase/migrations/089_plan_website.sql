-- ============================================================
-- 089 — How each plan shows on the public website.
--
-- The website (agentesinlimite.com, section "Precios") reads the active
-- plans from GET /api/public/plans and draws the cards and the compare
-- table from them, so a price, limit or plan changed in Super admin →
-- Planes shows on the website without editing its HTML. The price,
-- name, description (the line under the name) and limits already live
-- in `plans`; this adds what only the website needs:
--
--   * features          — the card's bullet list, one per line. The
--                         numbers (AI replies, users, contacts, KB
--                         documents) are added by the website from the
--                         limits, so they don't go here.
--   * features_heading  — the label above the list ("Incluye",
--                         "Todo lo de Inicial, más"). Blank = "Incluye".
--   * featured          — the "El más elegido" tag and the highlighted card.
--   * contact_sales     — the button says "Hablar con ventas" (goes to the
--                         demo form) instead of "Contratar plan".
--   * show_on_website   — false = the plan still works and can be
--                         assigned, but the website doesn't list it.
--
-- Until this runs, /api/public/plans answers no plans and the website
-- keeps its hand-written prices. The UPDATEs copy the website's current
-- text into the three production plans (only where nothing was written
-- yet), so the cards look the same right after the switch.
--
-- Requires migration 074 (plans). Safe to run more than once.
-- ============================================================

DO $$
BEGIN
  IF to_regclass('public.plans') IS NULL THEN
    RAISE EXCEPTION 'Run migration 074 (plans) before 089';
  END IF;
END $$;

ALTER TABLE public.plans
  ADD COLUMN IF NOT EXISTS features text,
  ADD COLUMN IF NOT EXISTS features_heading text,
  ADD COLUMN IF NOT EXISTS featured boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS contact_sales boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS show_on_website boolean NOT NULL DEFAULT true;

-- Inicial
UPDATE public.plans
SET features_heading = 'Incluye',
    features = E'1 número de WhatsApp Business\nAgente de IA que atiende y vende\nPrecalificación de clientes por IA\nCatálogo con fotos y precios\nBase de conocimiento con tus documentos\nBandeja compartida y contactos\nChat para tu página web\nPaso a humano con aviso\nReportes básicos'
WHERE id = '5ce67c6a-6660-40d7-a69c-3facd86776c3' AND features IS NULL;

-- Profesional
UPDATE public.plans
SET features_heading = 'Todo lo de Inicial, más',
    featured = true,
    features = E'Agenda con citas por IA y recordatorios\nCitas desde el chat de tu web\nEmbudos de venta, cierres y leads\nAutomatizaciones y flujos de seguimiento\nGoogle Calendar\nReportes de IA y de ventas\nAsistente del dueño en Telegram y resumen semanal'
WHERE id = '156c7b6b-8366-4ba7-950c-6fcf03226fa7' AND features IS NULL;

-- Negocio
UPDATE public.plans
SET features_heading = 'Todo lo de Profesional, más',
    contact_sales = true,
    features = E'Un módulo de sector incluido\nConfiguramos tu agente contigo\nSoporte prioritario por WhatsApp'
WHERE id = '343b7448-4399-4aa4-b079-df9eb4fa58ce' AND features IS NULL;

NOTIFY pgrst, 'reload schema';
