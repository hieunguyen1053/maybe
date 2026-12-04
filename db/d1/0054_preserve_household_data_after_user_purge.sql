-- Keep creator attribution while the user exists. These records belong to the household.
ALTER TABLE imports ADD COLUMN creator_id TEXT REFERENCES users(id) ON DELETE SET NULL;
UPDATE imports SET creator_id=owner_id;
ALTER TABLE imports DROP COLUMN owner_id;
ALTER TABLE imports RENAME COLUMN creator_id TO owner_id;

ALTER TABLE family_exports ADD COLUMN creator_id TEXT REFERENCES users(id) ON DELETE SET NULL;
UPDATE family_exports SET creator_id=owner_id;
ALTER TABLE family_exports DROP COLUMN owner_id;
ALTER TABLE family_exports RENAME COLUMN creator_id TO owner_id;

CREATE TRIGGER family_preferences_chart_revision_insert AFTER INSERT ON family_preferences
BEGIN
  UPDATE ledger_revision SET revision=revision+1 WHERE id=1;
END;
