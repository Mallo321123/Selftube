-- Premieres get their own kind (setting "Premieren anzeigen"); start time of
-- premieres and scheduled streams, which RSS doesn't tell.
ALTER TABLE videos DROP CONSTRAINT videos_kind_check;
ALTER TABLE videos ADD CONSTRAINT videos_kind_check CHECK (kind IN ('video', 'short', 'live', 'upcoming', 'premiere'));
ALTER TABLE videos ADD COLUMN scheduled_at timestamptz;
ALTER TABLE videos ADD COLUMN live_checked_at timestamptz;
CREATE INDEX videos_unchecked_idx ON videos(published_at) WHERE view_count = 0 AND live_checked_at IS NULL;
