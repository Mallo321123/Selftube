-- Real playback time per user, video and day (for the statistics page).
-- Collected from the player's progress reports; imported history has no durations.
CREATE TABLE watch_time (
  user_id    bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id   text   NOT NULL,
  day        date   NOT NULL DEFAULT current_date,
  seconds    int    NOT NULL DEFAULT 0,
  sb_skipped int    NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day, video_id)
);
CREATE INDEX watch_time_user_video_idx ON watch_time(user_id, video_id);
