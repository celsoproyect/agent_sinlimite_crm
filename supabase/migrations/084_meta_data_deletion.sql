-- ============================================================
-- 084: Meta data deletion (Instagram)
--
-- Meta's App Review needs a data deletion callback and the privacy
-- policy promises that the data received from Instagram is deleted
-- after the business disconnects it. This table is the queue and the
-- audit log of those deletions:
--
-- * reason 'deletion_request': Meta's data deletion callback (the
--   Instagram account removed the app and asked for its data to be
--   deleted). Purged right away; `confirmation_code` is what Meta shows
--   the person, and /data-deletion?code=… shows its status.
-- * reason 'deauthorized' / 'disconnected': Meta's deauthorize callback
--   or "Desconectar" in Canales → Instagram. The token is deleted at
--   once; the rest is purged at `purge_after` (30 days) unless the same
--   Instagram account connects again first (status 'cancelled').
--
-- instagram_connections.app_user_id is the app-scoped id (`id` from
-- /me). Meta's signed_request carries that one, while ig_user_id is the
-- professional account id webhooks use, so callbacks match either.
--
-- Service role only (RLS on, no policies).
-- ============================================================

ALTER TABLE instagram_connections ADD COLUMN IF NOT EXISTS app_user_id TEXT;
CREATE INDEX IF NOT EXISTS instagram_connections_app_user_idx
  ON instagram_connections (app_user_id)
  WHERE app_user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS meta_data_deletions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  confirmation_code TEXT NOT NULL UNIQUE,
  platform TEXT NOT NULL DEFAULT 'instagram',
  -- The id Meta sent (signed_request user_id) or the connection's ig_user_id.
  platform_user_id TEXT NOT NULL,
  account_id UUID REFERENCES accounts(id) ON DELETE SET NULL,
  reason TEXT NOT NULL CHECK (reason IN ('deletion_request', 'deauthorized', 'disconnected')),
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'completed', 'cancelled', 'failed')),
  purge_after TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  -- What was deleted (counts), or the error.
  details JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS meta_data_deletions_due_idx
  ON meta_data_deletions (purge_after)
  WHERE status = 'scheduled';
CREATE INDEX IF NOT EXISTS meta_data_deletions_account_idx
  ON meta_data_deletions (account_id, status);

ALTER TABLE meta_data_deletions ENABLE ROW LEVEL SECURITY;
