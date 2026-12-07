-- Everything the watch page needs for an archived video when YouTube is gone.
CREATE TABLE archive_meta (
  video_id    text PRIMARY KEY,
  details     jsonb,                    -- VideoDetails without related videos and captions
  thumb       bytea,
  thumb_type  text,
  complete    boolean NOT NULL DEFAULT false,
  attempts    int NOT NULL DEFAULT 0,
  tried_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE archive_captions (
  video_id  text NOT NULL REFERENCES archive_meta(video_id) ON DELETE CASCADE,
  lang      text NOT NULL,
  auto      boolean NOT NULL,
  name      text NOT NULL,
  vtt       text NOT NULL,
  PRIMARY KEY (video_id, lang, auto)
);

-- Automatic retries of failed downloads
ALTER TABLE archive_files ADD COLUMN attempts int NOT NULL DEFAULT 0;
ALTER TABLE archive_files ADD COLUMN retry_at timestamptz;
