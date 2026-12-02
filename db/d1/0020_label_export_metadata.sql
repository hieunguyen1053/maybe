ALTER TABLE categories ADD COLUMN family_id TEXT NOT NULL DEFAULT '1';
ALTER TABLE categories ADD COLUMN created_at TEXT NOT NULL DEFAULT '';
ALTER TABLE categories ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
ALTER TABLE categories ADD COLUMN billed_products TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(billed_products));
ALTER TABLE categories ADD COLUMN plaid_region TEXT NOT NULL DEFAULT 'us';
ALTER TABLE categories ADD COLUMN institution_url TEXT;
ALTER TABLE categories ADD COLUMN institution_id TEXT;
ALTER TABLE categories ADD COLUMN institution_color TEXT;
ALTER TABLE categories ADD COLUMN status TEXT NOT NULL DEFAULT 'good';
ALTER TABLE categories ADD COLUMN raw_payload TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(raw_payload));

ALTER TABLE tags ADD COLUMN family_id TEXT NOT NULL DEFAULT '1';
ALTER TABLE tags ADD COLUMN created_at TEXT NOT NULL DEFAULT '';
ALTER TABLE tags ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';

ALTER TABLE merchants ADD COLUMN family_id TEXT NOT NULL DEFAULT '1';
ALTER TABLE merchants ADD COLUMN created_at TEXT NOT NULL DEFAULT '';
ALTER TABLE merchants ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
ALTER TABLE merchants ADD COLUMN logo_url TEXT;
ALTER TABLE merchants ADD COLUMN website_url TEXT;
ALTER TABLE merchants ADD COLUMN type TEXT NOT NULL DEFAULT 'FamilyMerchant';
ALTER TABLE merchants ADD COLUMN source TEXT;
ALTER TABLE merchants ADD COLUMN provider_merchant_id TEXT;

UPDATE categories SET created_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE created_at='';
UPDATE tags SET created_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE created_at='';
UPDATE merchants SET created_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE created_at='';
