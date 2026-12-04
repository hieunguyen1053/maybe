-- Save rows affected by the foreign-key actions when the old label tables are dropped.
CREATE TABLE label_upgrade_categories AS SELECT id,category_id FROM entries WHERE category_id IS NOT NULL;
CREATE TABLE label_upgrade_entry_tags AS SELECT * FROM entry_tags;
CREATE TABLE label_upgrade_budget_categories AS SELECT * FROM budget_categories;

DROP TRIGGER entries_transaction_timestamps_update;
DROP TRIGGER budget_category_export_revision_insert;
DROP TRIGGER budget_category_export_revision_update;
DROP TRIGGER budget_category_export_revision_delete;

CREATE TABLE categories_case_sensitive (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  classification TEXT NOT NULL CHECK(classification IN ('income','expense')),
  color TEXT NOT NULL DEFAULT '#6578af',
  icon TEXT NOT NULL DEFAULT 'tag',
  parent_id TEXT REFERENCES categories_case_sensitive(id) ON DELETE SET NULL,
  family_id TEXT NOT NULL DEFAULT '1',
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  billed_products TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(billed_products)),
  plaid_region TEXT NOT NULL DEFAULT 'us',
  institution_url TEXT,
  institution_id TEXT,
  institution_color TEXT,
  status TEXT NOT NULL DEFAULT 'good',
  raw_payload TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(raw_payload))
) STRICT;

CREATE TABLE tags_case_sensitive (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#6578af',
  family_id TEXT NOT NULL DEFAULT '1',
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  UNIQUE(family_id,name)
) STRICT;

INSERT INTO categories_case_sensitive SELECT * FROM categories;
INSERT INTO tags_case_sensitive SELECT * FROM tags;
DROP TABLE categories;
DROP TABLE tags;
ALTER TABLE categories_case_sensitive RENAME TO categories;
ALTER TABLE tags_case_sensitive RENAME TO tags;

UPDATE entries SET category_id=(SELECT old.category_id FROM label_upgrade_categories old WHERE old.id=entries.id)
  WHERE id IN (SELECT id FROM label_upgrade_categories);
INSERT INTO entry_tags SELECT * FROM label_upgrade_entry_tags;
INSERT INTO budget_categories SELECT * FROM label_upgrade_budget_categories;

DROP TABLE label_upgrade_categories;
DROP TABLE label_upgrade_entry_tags;
DROP TABLE label_upgrade_budget_categories;

CREATE INDEX categories_family_name ON categories(family_id,name);

-- Earlier Workers versions allowed one exact name in two classifications. Keep those records
-- and check uniqueness when inserting a category or changing the name or household.
CREATE TRIGGER categories_name_insert BEFORE INSERT ON categories
WHEN NOT EXISTS(SELECT 1 FROM categories WHERE id=NEW.id)
  AND EXISTS(SELECT 1 FROM categories WHERE family_id=NEW.family_id AND name=NEW.name)
BEGIN
  SELECT RAISE(ABORT,'Category name has already been taken');
END;

CREATE TRIGGER categories_name_update BEFORE UPDATE OF name,family_id ON categories
WHEN (NEW.name IS NOT OLD.name OR NEW.family_id IS NOT OLD.family_id)
  AND EXISTS(SELECT 1 FROM categories WHERE id<>OLD.id AND family_id=NEW.family_id AND name=NEW.name)
BEGIN
  SELECT RAISE(ABORT,'Category name has already been taken');
END;

CREATE TRIGGER categories_family_id_insert AFTER INSERT ON categories
WHEN NEW.family_id IN ('','1')
BEGIN
  UPDATE categories SET family_id=(SELECT family_id FROM family_preferences WHERE id=1) WHERE id=NEW.id;
END;

CREATE TRIGGER tags_family_id_insert AFTER INSERT ON tags
WHEN NEW.family_id IN ('','1')
BEGIN
  UPDATE tags SET family_id=(SELECT family_id FROM family_preferences WHERE id=1) WHERE id=NEW.id;
END;

CREATE TRIGGER entries_transaction_timestamps_update AFTER UPDATE ON entries
WHEN NEW.kind IN ('transaction','transfer') AND NEW.transaction_updated_at IS OLD.transaction_updated_at AND (
  NEW.kind IS NOT OLD.kind OR NEW.transaction_kind IS NOT OLD.transaction_kind OR
  NEW.category_id IS NOT OLD.category_id OR NEW.merchant_id IS NOT OLD.merchant_id OR
  NEW.category_locked IS NOT OLD.category_locked OR NEW.merchant_locked IS NOT OLD.merchant_locked OR
  NEW.tag_locked IS NOT OLD.tag_locked)
BEGIN
  UPDATE entries SET transaction_updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=NEW.id;
END;

CREATE TRIGGER budget_category_export_revision_insert AFTER INSERT ON budget_categories BEGIN
  UPDATE ledger_revision SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER budget_category_export_revision_update AFTER UPDATE ON budget_categories BEGIN
  UPDATE ledger_revision SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER budget_category_export_revision_delete AFTER DELETE ON budget_categories BEGIN
  UPDATE ledger_revision SET revision=revision+1 WHERE id=1;
END;

UPDATE ledger_revision SET revision=revision+1 WHERE id=1;
