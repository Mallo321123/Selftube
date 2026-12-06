-- Server archive: one file per (video, quality), shared by every user who wants it.
CREATE TABLE archive_files (
  id            bigserial PRIMARY KEY,
  video_id      text NOT NULL,
  quality       text NOT NULL,          -- '2160' … '144' (max height) or 'audio'
  status        text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'downloading', 'done', 'error')),
  progress      real NOT NULL DEFAULT 0,
  file_name     text,                   -- relative to ARCHIVE_DIR
  mime          text,
  size_bytes    bigint NOT NULL DEFAULT 0, -- estimate while queued, real size when done
  height        int,
  error         text,
  title         text,
  channel_id    text,
  channel_name  text,
  duration_s    int,
  created_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz,
  UNIQUE (video_id, quality)
);
CREATE INDEX archive_files_queue_idx ON archive_files(created_at) WHERE status IN ('queued', 'downloading');

-- Permanent entries in a user's archive (count towards the quota)
CREATE TABLE archive_items (
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file_id     bigint NOT NULL REFERENCES archive_files(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, file_id)
);
CREATE INDEX archive_items_file_idx ON archive_items(file_id);

-- Temporary downloads to the client ("Herunterladen"), removed after a few hours
CREATE TABLE archive_downloads (
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file_id     bigint NOT NULL REFERENCES archive_files(id) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL,
  PRIMARY KEY (user_id, file_id)
);
CREATE INDEX archive_downloads_file_idx ON archive_downloads(file_id);

-- NULL = default quota from the admin settings
ALTER TABLE users ADD COLUMN archive_quota_mb int;
