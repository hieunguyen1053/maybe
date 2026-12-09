CREATE TABLE mobile_devices (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  device_name TEXT NOT NULL,
  device_type TEXT NOT NULL CHECK(device_type IN ('ios','android')),
  os_version TEXT NOT NULL,
  app_version TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  oauth_client_id TEXT REFERENCES oauth_clients(id) ON DELETE SET NULL,
  UNIQUE(user_id,device_id)
) STRICT;
CREATE INDEX mobile_devices_user ON mobile_devices(user_id);
CREATE INDEX mobile_devices_oauth_client ON mobile_devices(oauth_client_id);
