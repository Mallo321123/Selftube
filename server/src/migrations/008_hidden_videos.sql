-- "Nicht interessiert": single videos a user doesn't want to see suggested
CREATE TABLE hidden_videos (
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id    text NOT NULL,
  channel_id  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, video_id)
);
