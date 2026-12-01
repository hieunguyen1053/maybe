CREATE TABLE mfa_challenges (
  digest TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  password_hash TEXT NOT NULL,
  next TEXT,
  expires_at INTEGER NOT NULL
) STRICT;
