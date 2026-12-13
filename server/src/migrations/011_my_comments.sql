-- The user's own YouTube comments (posted here or imported from Takeout) and
-- the answers to them. YouTube can't list "my comments", so we keep the IDs.
CREATE TABLE user_comments (
  user_id     bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  comment_id  text NOT NULL,            -- "<thread>" or "<thread>.<reply>"
  thread_id   text NOT NULL,
  video_id    text NOT NULL,
  text        text NOT NULL,
  created_at  timestamptz NOT NULL,
  added_at    timestamptz NOT NULL,     -- only answers after this count as new
  PRIMARY KEY (user_id, comment_id)
);
CREATE INDEX user_comments_thread_idx ON user_comments(thread_id);

CREATE TABLE comment_threads (
  thread_id     text PRIMARY KEY,
  author        text,
  author_avatar text,
  text          text,
  published_at  timestamptz,
  reply_count   int,                    -- as reported by YouTube at the last check
  active_at     timestamptz,            -- latest answer
  gone          boolean NOT NULL DEFAULT false,
  checked_at    timestamptz
);

CREATE TABLE comment_replies (
  comment_id    text PRIMARY KEY,
  thread_id     text NOT NULL REFERENCES comment_threads(thread_id) ON DELETE CASCADE,
  author        text NOT NULL,
  author_id     text,
  author_avatar text,
  text          text NOT NULL,
  published_at  timestamptz NOT NULL,
  found_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX comment_replies_thread_idx ON comment_replies(thread_id, published_at);

ALTER TABLE users ADD COLUMN comments_seen_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE google_accounts ADD COLUMN channel_id text;
ALTER TABLE google_accounts ADD COLUMN channel_handle text;
