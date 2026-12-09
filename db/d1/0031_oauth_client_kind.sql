ALTER TABLE oauth_clients ADD COLUMN client_kind TEXT NOT NULL DEFAULT 'user'
  CHECK(client_kind IN ('user','mobile'));
CREATE INDEX oauth_clients_kind_owner ON oauth_clients(client_kind,owner_id);
