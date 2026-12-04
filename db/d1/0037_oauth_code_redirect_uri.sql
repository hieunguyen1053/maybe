ALTER TABLE oauth_codes ADD COLUMN redirect_uri TEXT NOT NULL DEFAULT '';
UPDATE oauth_codes SET redirect_uri=(SELECT redirect_uri FROM oauth_clients WHERE oauth_clients.id=oauth_codes.client_id);
