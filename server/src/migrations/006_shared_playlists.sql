-- Playlists shared with other users of the instance
CREATE TABLE playlist_members (
  playlist_id  bigint NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  user_id      bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role         text NOT NULL DEFAULT 'editor' CHECK (role IN ('editor', 'viewer')),
  added_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (playlist_id, user_id)
);
CREATE INDEX playlist_members_user_idx ON playlist_members(user_id);

-- who put a video into a (shared) playlist
ALTER TABLE playlist_items ADD COLUMN added_by bigint REFERENCES users(id) ON DELETE SET NULL;
