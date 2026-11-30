-- ============================================================
-- 088 — Client accounts: created by the super admin, or by public
-- signup with a free trial, plus the onboarding wizard.
--
--   * accounts.business_type — what kind of business the account is
--     (general, appointments, clinic, restaurant, events, real_estate,
--     store). It switches on that business's own modules on top of the
--     plan (src/lib/accounts/business-types.ts).
--   * accounts.onboarding_completed_at — NULL = the owner still has to
--     go through the onboarding wizard (/onboarding). Every account that
--     exists when this migration first runs is marked done, so only new
--     accounts see the wizard.
--   * platform_settings.signup_enabled / signup_plan_id /
--     signup_trial_days — the public signup switch and the trial plan
--     every self-registered account gets. Closed by default.
--   * handle_new_user: a new account now starts SUSPENDED. The app
--     gives it its plan right away (Super admin → "Crear cuenta de
--     cliente", or the public signup's trial). A user created any other
--     way (Supabase dashboard, a direct call to the Auth API that skips
--     the captcha) gets an account that can't use anything until a
--     super admin assigns a plan, so no account runs without a plan.
--
-- Requires migration 074 (plans). Safe to run more than once.
-- ============================================================

DO $$
BEGIN
  IF to_regclass('public.plans') IS NULL THEN
    RAISE EXCEPTION 'Run migration 074 (plans) before 088';
  END IF;
END
$$;

ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS business_type TEXT;

ALTER TABLE public.accounts DROP CONSTRAINT IF EXISTS accounts_business_type_check;
ALTER TABLE public.accounts
  ADD CONSTRAINT accounts_business_type_check CHECK (
    business_type IS NULL OR business_type IN (
      'general', 'appointments', 'clinic', 'restaurant', 'events', 'real_estate', 'store'
    )
  );

-- Added (and backfilled) only once, so running this again never marks
-- a new account's pending wizard as done.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'accounts'
      AND column_name = 'onboarding_completed_at'
  ) THEN
    ALTER TABLE public.accounts ADD COLUMN onboarding_completed_at TIMESTAMPTZ;
    UPDATE public.accounts SET onboarding_completed_at = now();
  END IF;
END
$$;

ALTER TABLE public.platform_settings
  ADD COLUMN IF NOT EXISTS signup_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS signup_plan_id UUID REFERENCES public.plans(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS signup_trial_days INTEGER NOT NULL DEFAULT 14;

ALTER TABLE public.platform_settings DROP CONSTRAINT IF EXISTS platform_settings_signup_trial_days_check;
ALTER TABLE public.platform_settings
  ADD CONSTRAINT platform_settings_signup_trial_days_check
  CHECK (signup_trial_days BETWEEN 1 AND 90);

-- Same as migration 017, except the new account starts suspended.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_full_name TEXT;
  v_account_id UUID;
BEGIN
  v_full_name := COALESCE(NEW.raw_user_meta_data->>'full_name', '');

  INSERT INTO public.accounts (name, owner_user_id, plan_status)
  VALUES (COALESCE(NULLIF(v_full_name, ''), NEW.email, 'My account'), NEW.id, 'suspended')
  RETURNING id INTO v_account_id;

  INSERT INTO public.profiles (user_id, full_name, email, account_id, account_role)
  VALUES (NEW.id, v_full_name, NEW.email, v_account_id, 'owner');

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Failed to bootstrap account/profile for user %: %', NEW.id, SQLERRM;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.handle_new_user() OWNER TO postgres;
