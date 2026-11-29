-- ============================================================
-- 085: Facebook Messenger (module `messenger`, off by default)
--
-- A business connects one Facebook Page with Facebook Login for
-- Business (Canales → Facebook Messenger). Its Messenger chats land in
-- the inbox as conversations with channel 'messenger', and the AI
-- agent, flows, automations and the team answer them through the Send
-- API with the Page token.
--
-- * messenger_connections: one Page per CRM account and one CRM
--   account per Page (both unique), so a webhook (routed by the Page
--   id) can only ever write into that account. access_token is the
--   Page token, encrypted (AES-256-GCM, ENCRYPTION_KEY). fb_user_id is
--   the app-scoped id of the person who connected it: Meta's
--   deauthorize and data deletion callbacks carry that id.
--   Service role only (RLS on, no policies).
-- * contacts.messenger_id: the Page-scoped id (PSID) of the customer.
-- * conversations.channel accepts 'messenger'.
--
-- Deletions use meta_data_deletions (084) with platform 'messenger'.
-- Code tolerates this migration not having run (42P01/42703).
-- ============================================================

CREATE TABLE IF NOT EXISTS messenger_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
  page_id TEXT NOT NULL,
  page_name TEXT,
  page_picture_url TEXT,
  access_token TEXT NOT NULL,
  fb_user_id TEXT,
  ai_enabled BOOLEAN NOT NULL DEFAULT true,
  connected_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS messenger_connections_page_idx
  ON messenger_connections (page_id);
CREATE INDEX IF NOT EXISTS messenger_connections_fb_user_idx
  ON messenger_connections (fb_user_id)
  WHERE fb_user_id IS NOT NULL;

ALTER TABLE messenger_connections ENABLE ROW LEVEL SECURITY;

ALTER TABLE conversations DROP CONSTRAINT IF EXISTS conversations_channel_check;
ALTER TABLE conversations
  ADD CONSTRAINT conversations_channel_check
  CHECK (channel IN ('whatsapp', 'web', 'instagram', 'messenger'));

ALTER TABLE contacts ADD COLUMN IF NOT EXISTS messenger_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS contacts_account_messenger_idx
  ON contacts (account_id, messenger_id)
  WHERE messenger_id IS NOT NULL;
