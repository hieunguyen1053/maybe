CREATE TABLE oauth_revoked_access_tokens (
  access_hash TEXT PRIMARY KEY,
  revoked_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

CREATE TRIGGER oauth_access_token_revoked AFTER DELETE ON oauth_tokens
WHEN OLD.refresh_expires_at IS NULL OR OLD.expires_at > unixepoch()
BEGIN
  INSERT INTO oauth_revoked_access_tokens(access_hash) VALUES (OLD.access_hash) ON CONFLICT DO NOTHING;
END;

CREATE TRIGGER oauth_access_token_rotated AFTER UPDATE OF access_hash ON oauth_tokens
WHEN NEW.access_hash <> OLD.access_hash
BEGIN
  INSERT INTO oauth_revoked_access_tokens(access_hash) VALUES (OLD.access_hash) ON CONFLICT DO NOTHING;
END;
