-- ============================================================
-- 091_security_hardening.sql
--
-- Security hardening found in the 2026-11-30 review. Idempotent: every
-- section is guarded (to_regclass / IF EXISTS / pg_proc lookups), so the
-- whole file can be pasted into the Supabase SQL Editor again safely.
--
--   1. chat-media: no more anonymous LIST/SELECT through the API. The
--      bucket stays public, so /storage/v1/object/public/... URLs (what
--      the app, Meta and the widget use) keep working; only members of
--      the folder's account can select the rows (needed for remove()).
--   2. profiles: authenticated/anon can no longer INSERT a profile (the
--      only real path is handle_new_user, SECURITY DEFINER).
--   3. Internal SECURITY DEFINER helpers are service-role only.
--   4. accounts.owner_user_id can't be changed by an authenticated
--      session (transfer_account_ownership is SECURITY DEFINER and
--      keeps working).
--   5. account_plan_limit only answers for the caller's own account.
--   6. account_invitations gets the "signup slot" columns used by
--      /api/invitations/[token]/signup (one confirmed login per link).
--   7. telegram_ops_state: the owner assistant's pending confirmations
--      ("¿confirmas cancelar…?") survive a restart or deploy.
-- ============================================================

-- ------------------------------------------------------------
-- 1. chat-media read policy
-- ------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('storage.objects') IS NULL THEN
    RETURN;
  END IF;

  DROP POLICY IF EXISTS "Chat media is publicly readable" ON storage.objects;
  DROP POLICY IF EXISTS "Members can read chat media" ON storage.objects;

  CREATE POLICY "Members can read chat media"
    ON storage.objects
    FOR SELECT
    TO authenticated
    USING (
      bucket_id = 'chat-media'
      AND EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.user_id = auth.uid()
          AND ('account-' || p.account_id::text) = (storage.foldername(name))[1]
      )
    );
END $$;

-- ------------------------------------------------------------
-- 2. profiles: no INSERT from the API
-- ------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.profiles') IS NULL THEN
    RETURN;
  END IF;
  DROP POLICY IF EXISTS profiles_insert ON public.profiles;
END $$;

CREATE OR REPLACE FUNCTION public.enforce_profile_insert_privilege()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- handle_new_user and other SECURITY DEFINER paths run as postgres;
  -- the service role is trusted. Only API sessions are refused.
  IF current_user IN ('authenticated', 'anon') THEN
    RAISE EXCEPTION 'profiles are created by the system, not the API'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.enforce_profile_insert_privilege() OWNER TO postgres;

DO $$
BEGIN
  IF to_regclass('public.profiles') IS NULL THEN
    RETURN;
  END IF;
  DROP TRIGGER IF EXISTS enforce_profile_insert_privilege ON public.profiles;
  CREATE TRIGGER enforce_profile_insert_privilege
    BEFORE INSERT ON public.profiles
    FOR EACH ROW
    EXECUTE FUNCTION public.enforce_profile_insert_privilege();
END $$;

-- ------------------------------------------------------------
-- 3. Internal helpers: service role only (every overload)
--
-- _bcast_bump / recompute_broadcast_counts run from the broadcast
-- trigger (SECURITY DEFINER, so as their owner); the others are called
-- by the server with the service role key.
-- ------------------------------------------------------------
DO $$
DECLARE
  fn regprocedure;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        '_bcast_bump',
        'recompute_broadcast_counts',
        'record_webhook_failure',
        'claim_ai_reply_slot',
        'release_ai_reply_slot'
      )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn);
  END LOOP;
END $$;

-- ------------------------------------------------------------
-- 4. accounts.owner_user_id is not editable by API sessions
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_account_owner_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- transfer_account_ownership (SECURITY DEFINER) runs as postgres and
  -- the service role is trusted; a direct PATCH from the browser isn't.
  IF NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id
     AND current_user IN ('authenticated', 'anon')
  THEN
    RAISE EXCEPTION 'the account owner can only change through an ownership transfer'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.enforce_account_owner_immutable() OWNER TO postgres;

DO $$
BEGIN
  IF to_regclass('public.accounts') IS NULL THEN
    RETURN;
  END IF;
  DROP TRIGGER IF EXISTS accounts_owner_immutable_guard ON public.accounts;
  CREATE TRIGGER accounts_owner_immutable_guard
    BEFORE UPDATE ON public.accounts
    FOR EACH ROW
    EXECUTE FUNCTION public.enforce_account_owner_immutable();
END $$;

-- ------------------------------------------------------------
-- 5. account_plan_limit: own account (or super admin) only
--
-- The contact-limit trigger calls it as `authenticated` for the
-- caller's own account, so it keeps the grant; another account's
-- limit answers NULL (nothing leaks; RLS then rejects the insert).
-- ------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.plans') IS NULL OR to_regclass('public.account_extras') IS NULL THEN
    RAISE NOTICE '091: plans tables missing (migration 074 not applied), skipping account_plan_limit';
    RETURN;
  END IF;

  EXECUTE $fn$
    CREATE OR REPLACE FUNCTION public.account_plan_limit(p_account UUID, p_resource TEXT)
    RETURNS INTEGER
    LANGUAGE plpgsql
    STABLE
    SECURITY DEFINER
    SET search_path = public
    AS $body$
    DECLARE
      result INTEGER;
    BEGIN
      IF auth.uid() IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM public.profiles pr
           WHERE pr.user_id = auth.uid()
             AND (pr.account_id = p_account OR pr.is_super_admin)
         )
      THEN
        RETURN NULL;
      END IF;

      SELECT CASE
        WHEN s.base IS NULL THEN NULL
        ELSE s.base + COALESCE((
          SELECT SUM(e.quantity)::int
          FROM public.account_extras e
          WHERE e.account_id = p_account
            AND e.resource = p_resource
            AND (e.expires_at IS NULL OR e.expires_at > now())
        ), 0)
      END
      INTO result
      FROM (
        SELECT CASE p_resource
          WHEN 'ai_replies' THEN p.ai_replies_month
          WHEN 'users' THEN p.max_users
          WHEN 'contacts' THEN p.max_contacts
          WHEN 'broadcasts' THEN p.broadcasts_month
          WHEN 'kb_documents' THEN p.max_kb_documents
        END AS base
        FROM public.accounts a
        JOIN public.plans p ON p.id = a.plan_id
        WHERE a.id = p_account
      ) s;

      RETURN result;
    END;
    $body$
  $fn$;

  ALTER FUNCTION public.account_plan_limit(UUID, TEXT) OWNER TO postgres;
  REVOKE ALL ON FUNCTION public.account_plan_limit(UUID, TEXT) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.account_plan_limit(UUID, TEXT) TO authenticated, service_role;
END $$;

-- ------------------------------------------------------------
-- 6. Invite signup slot
-- ------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.account_invitations') IS NULL THEN
    RETURN;
  END IF;
  ALTER TABLE public.account_invitations
    ADD COLUMN IF NOT EXISTS signup_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS signup_email TEXT,
    ADD COLUMN IF NOT EXISTS signup_at TIMESTAMPTZ;
END $$;

-- ------------------------------------------------------------
-- 7. Telegram owner assistant: pending confirmations
--    (RLS on, no policies: service role only)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.telegram_ops_state (
  account_id UUID PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
  state JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.telegram_ops_state ENABLE ROW LEVEL SECURITY;

NOTIFY pgrst, 'reload schema';
