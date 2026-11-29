-- 086: keyword rules on Facebook Page comments (feature module
-- `facebook_comments`, on top of `messenger`).
--
-- The Instagram rule engine (079/080/082) now also answers comments on the
-- connected Facebook Page's posts, through Messenger private replies
-- (`POST /{page-id}/messages` with `recipient.comment_id`):
--
-- * instagram_keyword_rules.channels: where the rule answers
--   ('instagram', 'facebook' or both). Existing rules stay Instagram only.
-- * instagram_keyword_rules.facebook_public_reply: on Facebook the public
--   reply under the comment (`POST /{comment-id}/comments`, permission
--   pages_manage_engagement) is opt-in per rule. Off by default.
-- * instagram_comments.channel / instagram_posts.channel: which network a
--   logged comment or a synced post belongs to. Facebook post ids look
--   like '<page-id>_<post-id>'; the comment log keeps the same unique
--   (account_id, comment_id), so a redelivered webhook never sends twice.
--
-- Until this runs, the server ignores Facebook comments (it can't log
-- them, so it never answers them). Idempotent — safe to re-run.

ALTER TABLE instagram_keyword_rules
  ADD COLUMN IF NOT EXISTS channels TEXT[] NOT NULL DEFAULT '{instagram}',
  ADD COLUMN IF NOT EXISTS facebook_public_reply BOOLEAN NOT NULL DEFAULT FALSE;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'instagram_keyword_rules_channels_check') THEN
    ALTER TABLE instagram_keyword_rules
      ADD CONSTRAINT instagram_keyword_rules_channels_check
      CHECK (cardinality(channels) > 0 AND channels <@ ARRAY['instagram', 'facebook']::TEXT[]);
  END IF;
END $$;

ALTER TABLE instagram_comments
  ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'instagram';
ALTER TABLE instagram_posts
  ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'instagram';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'instagram_comments_channel_check') THEN
    ALTER TABLE instagram_comments
      ADD CONSTRAINT instagram_comments_channel_check CHECK (channel IN ('instagram', 'facebook'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'instagram_posts_channel_check') THEN
    ALTER TABLE instagram_posts
      ADD CONSTRAINT instagram_posts_channel_check CHECK (channel IN ('instagram', 'facebook'));
  END IF;
END $$;

-- The Messenger inbound looks up a pending button by conversation.
CREATE INDEX IF NOT EXISTS instagram_comments_fb_pending_idx
  ON instagram_comments (account_id, conversation_id)
  WHERE dm_status = 'awaiting_tap' AND channel = 'facebook';
