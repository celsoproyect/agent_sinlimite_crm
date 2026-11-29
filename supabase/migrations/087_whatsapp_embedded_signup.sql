-- 087: WhatsApp Tech Provider — Embedded Signup v4 and Coexistence
-- (feature module `whatsapp_embedded_signup`, Canales → WhatsApp).
--
-- * whatsapp_config gets how the number was connected and, for numbers
--   onboarded from the WhatsApp Business app (Coexistence), when the
--   contacts and history syncs were requested (Meta allows each once,
--   within 24 hours of onboarding).
-- * whatsapp_signup_sessions logs every Embedded Signup session event the
--   browser receives (FINISH, FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING,
--   CANCEL, ERROR) and the server's result. Service role only.
--
-- The code tolerates this migration missing (42703 / 42P01): the manual
-- connection keeps working and Embedded Signup saves the basic columns.
-- Idempotent — safe to re-run.

ALTER TABLE whatsapp_config
  ADD COLUMN IF NOT EXISTS connection_mode TEXT NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS business_id TEXT,
  ADD COLUMN IF NOT EXISTS is_coexistence BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS onboarded_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS contacts_sync_requested_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS history_sync_requested_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS history_sync_status TEXT,
  ADD COLUMN IF NOT EXISTS account_event TEXT,
  ADD COLUMN IF NOT EXISTS account_event_at TIMESTAMPTZ;

ALTER TABLE whatsapp_config DROP CONSTRAINT IF EXISTS whatsapp_config_connection_mode_check;
ALTER TABLE whatsapp_config
  ADD CONSTRAINT whatsapp_config_connection_mode_check
  CHECK (connection_mode IN ('manual', 'embedded'));

COMMENT ON COLUMN whatsapp_config.connection_mode IS
  'manual = credentials pasted in Configuración → WhatsApp; embedded = '
  'connected by the client through Embedded Signup (business token from '
  'the code exchange). The platform''s own number in "direct" mode is a '
  'manual row whose token comes from WHATSAPP_DIRECT_SYSTEM_TOKEN.';
COMMENT ON COLUMN whatsapp_config.is_coexistence IS
  'The number also stays on the WhatsApp Business app (Coexistence): '
  'never /register it, and the owner''s phone replies arrive as '
  'smb_message_echoes.';
COMMENT ON COLUMN whatsapp_config.history_sync_status IS
  'Last history webhook state: importing, done or declined (code 2593109).';
COMMENT ON COLUMN whatsapp_config.account_event IS
  'Last account_update event for this WABA (PARTNER_REMOVED, '
  'ACCOUNT_OFFBOARDED, ACCOUNT_RECONNECTED, …).';

CREATE TABLE IF NOT EXISTS whatsapp_signup_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  -- finish | finish_coexistence | cancel | error | completed | failed
  event TEXT NOT NULL,
  waba_id TEXT,
  phone_number_id TEXT,
  business_id TEXT,
  coexistence BOOLEAN NOT NULL DEFAULT FALSE,
  current_step TEXT,
  error_code TEXT,
  error_message TEXT,
  meta_session_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_signup_sessions_account
  ON whatsapp_signup_sessions (account_id, created_at DESC);

-- RLS on with no policies: only the service role reads or writes it.
ALTER TABLE whatsapp_signup_sessions ENABLE ROW LEVEL SECURITY;
