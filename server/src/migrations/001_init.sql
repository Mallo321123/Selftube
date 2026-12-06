-- Selftube initial schema

CREATE TABLE users (
  id            bigserial PRIMARY KEY,
  username      text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  is_admin      boolean NOT NULL DEFAULT false,
  settings      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  token_hash  bytea PRIMARY KEY,
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_agent  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  last_seen   timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);
CREATE INDEX sessions_user_idx ON sessions(user_id);

CREATE TABLE app_settings (
  key   text PRIMARY KEY,
  value jsonb NOT NULL
);

-- Cached YouTube channel metadata
CREATE TABLE channels (
  id               text PRIMARY KEY,
  name             text,
  handle           text,
  avatar_url       text,
  subscriber_text  text,
  last_fetched_at  timestamptz,
  next_fetch_at    timestamptz NOT NULL DEFAULT now(),
  fail_count       int NOT NULL DEFAULT 0,
  last_error       text
);

-- Cached YouTube video metadata (feeds, history, playlists)
CREATE TABLE videos (
  id            text PRIMARY KEY,
  channel_id    text,
  channel_name  text,
  title         text,
  published_at  timestamptz,
  duration_s    int,
  view_count    bigint,
  kind          text NOT NULL DEFAULT 'video' CHECK (kind IN ('video', 'short', 'live', 'upcoming')),
  needs_meta    boolean NOT NULL DEFAULT false,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX videos_channel_published_idx ON videos(channel_id, published_at DESC);
CREATE INDEX videos_needs_meta_idx ON videos(id) WHERE needs_meta;

CREATE TABLE subscriptions (
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id  text NOT NULL REFERENCES channels(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, channel_id)
);
CREATE INDEX subscriptions_channel_idx ON subscriptions(channel_id);

-- One row per (user, video): latest watch + resume position
CREATE TABLE watch_history (
  user_id          bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  video_id         text NOT NULL,
  last_watched_at  timestamptz NOT NULL DEFAULT now(),
  position_s       real NOT NULL DEFAULT 0,
  duration_s       real,
  watch_count      int NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, video_id)
);
CREATE INDEX watch_history_recent_idx ON watch_history(user_id, last_watched_at DESC);

CREATE TABLE playlists (
  id           bigserial PRIMARY KEY,
  user_id      bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title        text NOT NULL,
  description  text NOT NULL DEFAULT '',
  special      text CHECK (special IN ('watch_later', 'liked')),
  source_id    text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, special)
);
CREATE INDEX playlists_user_idx ON playlists(user_id);

CREATE TABLE playlist_items (
  playlist_id  bigint NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  video_id     text NOT NULL,
  position     double precision NOT NULL,
  added_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (playlist_id, video_id)
);
CREATE INDEX playlist_items_order_idx ON playlist_items(playlist_id, position);

CREATE TABLE google_accounts (
  user_id        bigint PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  refresh_token  text NOT NULL,          -- AES-GCM encrypted
  access_token   text,                   -- AES-GCM encrypted
  expires_at     timestamptz,
  channel_title  text,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE imports (
  id          bigserial PRIMARY KEY,
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status      text NOT NULL DEFAULT 'running',
  summary     jsonb NOT NULL DEFAULT '{}'::jsonb,
  error       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
