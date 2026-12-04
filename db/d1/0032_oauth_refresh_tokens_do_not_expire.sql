CREATE TABLE oauth_tokens_new (
  access_hash TEXT PRIMARY KEY,
  refresh_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id TEXT REFERENCES oauth_clients(id) ON DELETE CASCADE,
  device_id TEXT,
  scope TEXT NOT NULL CHECK(scope IN ('read', 'read_write')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  refresh_expires_at INTEGER
) STRICT;

INSERT INTO oauth_tokens_new(access_hash,refresh_hash,user_id,client_id,device_id,scope,created_at,expires_at,refresh_expires_at)
  SELECT access_hash,refresh_hash,user_id,client_id,device_id,scope,created_at,expires_at,NULL FROM oauth_tokens;

DROP TABLE oauth_tokens;
ALTER TABLE oauth_tokens_new RENAME TO oauth_tokens;
CREATE INDEX oauth_tokens_user ON oauth_tokens(user_id);
