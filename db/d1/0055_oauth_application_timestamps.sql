ALTER TABLE oauth_clients ADD COLUMN created_at INTEGER;
ALTER TABLE oauth_clients ADD COLUMN updated_at INTEGER;

-- Recover the earliest available timestamp for existing applications.
UPDATE oauth_clients SET created_at=(
  SELECT MIN(timestamp) FROM (
    SELECT t.created_at AS timestamp FROM oauth_tokens t WHERE t.client_id=oauth_clients.id
    UNION ALL SELECT g.expires_at-600 FROM oauth_codes g WHERE g.client_id=oauth_clients.id
    UNION ALL SELECT unixepoch(d.created_at) FROM mobile_devices d WHERE d.oauth_client_id=oauth_clients.id
  )
);
UPDATE oauth_clients SET updated_at=created_at;
UPDATE oauth_clients SET confidential=0 WHERE client_kind='mobile';

CREATE TRIGGER oauth_clients_timestamps_insert AFTER INSERT ON oauth_clients
WHEN NEW.created_at IS NULL OR NEW.updated_at IS NULL
BEGIN
  UPDATE oauth_clients SET created_at=COALESCE(NEW.created_at,unixepoch()),
    updated_at=COALESCE(NEW.updated_at,NEW.created_at,unixepoch()) WHERE id=NEW.id;
END;

ALTER TABLE oauth_tokens ADD COLUMN client_credentials INTEGER NOT NULL DEFAULT 0 CHECK(client_credentials IN (0,1));
-- Starting with migration 0032, service tokens alone carry a bounded refresh timestamp.
UPDATE oauth_tokens SET client_credentials=1 WHERE refresh_expires_at IS NOT NULL AND client_id IS NOT NULL AND device_id IS NULL;
CREATE INDEX oauth_codes_user_client ON oauth_codes(user_id,client_id);
