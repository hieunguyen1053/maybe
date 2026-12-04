ALTER TABLE oauth_clients ADD COLUMN scopes TEXT;
UPDATE oauth_clients SET scopes=scope;

ALTER TABLE oauth_codes ADD COLUMN scopes TEXT;
UPDATE oauth_codes SET scopes=scope;

ALTER TABLE oauth_tokens ADD COLUMN scopes TEXT;
UPDATE oauth_tokens SET scopes=scope;
