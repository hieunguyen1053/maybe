ALTER TABLE ledger_revision ADD COLUMN updated_at TEXT;

UPDATE ledger_revision SET updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=1;

CREATE TRIGGER ledger_revision_timestamp AFTER UPDATE OF revision ON ledger_revision
WHEN OLD.revision IS NOT NEW.revision
BEGIN
  UPDATE ledger_revision SET updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=NEW.id;
END;

CREATE TRIGGER family_preferences_chart_revision AFTER UPDATE OF currency,timezone,family_id ON family_preferences
WHEN OLD.currency IS NOT NEW.currency OR OLD.timezone IS NOT NEW.timezone OR OLD.family_id IS NOT NEW.family_id
BEGIN
  UPDATE ledger_revision SET revision=revision+1 WHERE id=1;
END;
