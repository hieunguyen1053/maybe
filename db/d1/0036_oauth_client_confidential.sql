ALTER TABLE oauth_clients ADD COLUMN confidential INTEGER NOT NULL DEFAULT 1 CHECK(confidential IN (0,1));
