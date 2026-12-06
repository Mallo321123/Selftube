-- YouTube's "Made with AI" disclosure (only available on the watch page).
-- NULL = not checked yet.
ALTER TABLE videos ADD COLUMN ai boolean;
ALTER TABLE videos ADD COLUMN ai_checked_at timestamptz;
CREATE INDEX videos_ai_unchecked_idx ON videos(published_at DESC) WHERE ai_checked_at IS NULL;
