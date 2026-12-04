ALTER TABLE api_keys ADD COLUMN revoked_at TEXT;
CREATE INDEX api_keys_active_user ON api_keys(user_id,created_at) WHERE revoked_at IS NULL;
