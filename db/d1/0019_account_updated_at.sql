ALTER TABLE accounts ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';

UPDATE accounts SET updated_at=created_at;
