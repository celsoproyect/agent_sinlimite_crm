-- ============================================================
-- 090: add-on modules with a price (Super admin → Planes → Módulos adicionales)
--
--   * plan_addons — the catalog of add-ons sold on top of any plan
--     ("Restaurante +$29/mes"): the modules each one switches on, its
--     monthly price, whether it is a sector module, and whether the
--     website lists it.
--   * plans.sector_modules_included — how many sector modules the plan
--     includes for free (Negocio = 1). The account's business type picks
--     which one; any other sector module is a paid add-on.
--   * account_extras.addon_id / price / currency — an add-on given to one
--     account, with the monthly price agreed for that client (the catalog
--     price by default). The client's monthly bill = plan + priced extras.
--
-- Before this, the business type switched its sector module on for free
-- on every plan. From now on it only does so when the plan includes a
-- sector module; accounts that already had one through their type keep it
-- as a $0 add-on (grandfathered below).
--
-- RLS on, no policies: the server reads the catalog with the service role.
-- Requires 074 (plans). Safe to run more than once.
-- ============================================================

DO $$
BEGIN
  IF to_regclass('public.plans') IS NULL OR to_regclass('public.account_extras') IS NULL THEN
    RAISE EXCEPTION 'Run migration 074 (plans) first';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.plan_addons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  description TEXT,
  modules JSONB NOT NULL DEFAULT '[]'::jsonb,
  price NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (price >= 0),
  currency TEXT NOT NULL DEFAULT 'USD',
  is_sector BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  show_on_website BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.plan_addons ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.plans
  ADD COLUMN IF NOT EXISTS sector_modules_included INTEGER NOT NULL DEFAULT 0
    CHECK (sector_modules_included >= 0);

ALTER TABLE public.account_extras
  ADD COLUMN IF NOT EXISTS addon_id UUID REFERENCES public.plan_addons(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS price NUMERIC(12, 2) CHECK (price IS NULL OR price >= 0),
  ADD COLUMN IF NOT EXISTS currency TEXT;

-- The sector modules the website already sells (+$29/month each).
-- Inmobiliaria is sold under its own brand, so it stays off the website.
INSERT INTO public.plan_addons (name, description, modules, price, is_sector, show_on_website, sort_order)
SELECT v.name, v.description, v.modules, v.price, true, v.show_on_website, v.sort_order
FROM (VALUES
  ('Profesionales',
   'Agenda por profesional, especialidades, servicios con duración, seguros y ausencias. Para clínicas, salones, spa y fisioterapia.',
   '["clinic"]'::jsonb, 29::numeric, true, 1),
  ('Restaurante',
   'Mesas, unión de mesas, lista de espera, pre-orden y no-shows.',
   '["restaurant", "waitlist"]'::jsonb, 29::numeric, true, 2),
  ('Eventos',
   'Salones, cotizaciones, depósito y embudo del evento.',
   '["events"]'::jsonb, 29::numeric, true, 3),
  ('Inmobiliaria',
   'Propiedades, búsqueda por amenidades, asesores y visitas.',
   '["properties"]'::jsonb, 29::numeric, false, 4)
) AS v(name, description, modules, price, show_on_website, sort_order)
WHERE NOT EXISTS (SELECT 1 FROM public.plan_addons);

-- Negocio includes one sector module (the website's "1 incluido").
UPDATE public.plans SET sector_modules_included = 1
WHERE id = '343b7448-4399-4aa4-b079-df9eb4fa58ce' AND sector_modules_included = 0;

-- Grandfather: accounts on a plan without an included sector module that
-- got theirs from the business type keep it, as a $0 add-on.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'accounts' AND column_name = 'business_type'
  ) THEN
    INSERT INTO public.account_extras (account_id, resource, quantity, module_key, addon_id, price, currency, note)
    SELECT a.id, 'module', 0, m.module_key, ad.id, 0, ad.currency,
           'Incluido por su tipo de negocio antes de los módulos adicionales'
    FROM public.accounts a
    JOIN public.plans p ON p.id = a.plan_id AND p.sector_modules_included = 0
    JOIN (VALUES ('clinic', 'clinic'), ('restaurant', 'restaurant'), ('events', 'events'),
                 ('real_estate', 'properties')) AS m(business_type, module_key)
      ON m.business_type = a.business_type
    JOIN LATERAL (
      SELECT id, currency FROM public.plan_addons
      WHERE modules ? m.module_key ORDER BY sort_order LIMIT 1
    ) ad ON true
    WHERE NOT EXISTS (
      SELECT 1 FROM public.account_extras e
      WHERE e.account_id = a.id AND e.resource = 'module' AND e.module_key = m.module_key
    );
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
