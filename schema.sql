CREATE TABLE IF NOT EXISTS rv_users (
  id UUID PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS rv_games (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES rv_users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  system TEXT NOT NULL,
  file_name TEXT NOT NULL,
  rom_key TEXT NOT NULL,
  rom_size BIGINT NOT NULL DEFAULT 0,
  save_key TEXT,
  save_file_name TEXT,
  save_size BIGINT,
  favorite BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS rv_games_user_created ON rv_games(user_id, created_at DESC);
