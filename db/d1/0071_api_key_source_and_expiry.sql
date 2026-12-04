DROP INDEX api_keys_single_active_user;
DROP INDEX api_keys_active_user;

ALTER TABLE api_keys ADD COLUMN source TEXT NOT NULL DEFAULT 'web' CHECK(source IN ('web','mobile'));
ALTER TABLE api_keys ADD COLUMN expires_at TEXT;

CREATE INDEX api_keys_active_user_source ON api_keys(user_id,source,created_at) WHERE revoked_at IS NULL;
