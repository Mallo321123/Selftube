-- Per-user channel blacklist: videos of these channels are never suggested.
CREATE TABLE blocked_channels (
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id  text NOT NULL,
  name        text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, channel_id)
);
