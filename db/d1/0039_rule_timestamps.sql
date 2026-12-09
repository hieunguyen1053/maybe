ALTER TABLE rules ADD COLUMN created_at TEXT NOT NULL DEFAULT '';
ALTER TABLE rules ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';

UPDATE rules
SET created_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
    updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
WHERE created_at='' OR updated_at='';

CREATE INDEX rules_updated_at ON rules(updated_at);
