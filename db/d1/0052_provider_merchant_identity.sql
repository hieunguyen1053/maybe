CREATE TABLE merchant_entry_references (id TEXT PRIMARY KEY, merchant_id TEXT NOT NULL) STRICT;
INSERT INTO merchant_entry_references SELECT id,merchant_id FROM entries WHERE merchant_id IS NOT NULL;

-- The old foreign key clears merchant_id when the parent table is dropped. Restore links without bumping entry timestamps.
DROP TRIGGER entries_transaction_timestamps_update;
CREATE TABLE merchants_updated (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT,
  family_id TEXT DEFAULT '1',
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  logo_url TEXT,
  website_url TEXT,
  type TEXT NOT NULL DEFAULT 'FamilyMerchant',
  source TEXT,
  provider_merchant_id TEXT
) STRICT;
INSERT INTO merchants_updated (id,name,color,family_id,created_at,updated_at,logo_url,website_url,type,source,provider_merchant_id)
  SELECT id,name,color,family_id,created_at,updated_at,logo_url,website_url,type,source,provider_merchant_id FROM merchants;
DROP TABLE merchants;
ALTER TABLE merchants_updated RENAME TO merchants;
CREATE INDEX merchants_family ON merchants(family_id);
CREATE UNIQUE INDEX family_merchants_name ON merchants(family_id,name) WHERE type='FamilyMerchant';
CREATE UNIQUE INDEX provider_merchants_source_name ON merchants(source,name) WHERE type='ProviderMerchant';
CREATE TRIGGER merchants_family_id_insert AFTER INSERT ON merchants
WHEN NEW.family_id IN ('','1')
BEGIN
  UPDATE merchants SET family_id=(SELECT family_id FROM family_preferences WHERE id=1) WHERE id=NEW.id;
END;

UPDATE entries SET merchant_id=(SELECT r.merchant_id FROM merchant_entry_references r WHERE r.id=entries.id)
WHERE id IN (SELECT id FROM merchant_entry_references);
DROP TABLE merchant_entry_references;
CREATE TRIGGER entries_transaction_timestamps_update AFTER UPDATE ON entries
WHEN NEW.kind IN ('transaction','transfer') AND NEW.transaction_updated_at IS OLD.transaction_updated_at AND (
  NEW.kind IS NOT OLD.kind OR NEW.transaction_kind IS NOT OLD.transaction_kind OR
  NEW.category_id IS NOT OLD.category_id OR NEW.merchant_id IS NOT OLD.merchant_id OR
  NEW.category_locked IS NOT OLD.category_locked OR NEW.merchant_locked IS NOT OLD.merchant_locked OR
  NEW.tag_locked IS NOT OLD.tag_locked)
BEGIN
  UPDATE entries SET transaction_updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=NEW.id;
END;
