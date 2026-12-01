ALTER TABLE accounts ADD COLUMN status TEXT NOT NULL DEFAULT 'active'
  CHECK(status IN ('active', 'draft', 'disabled', 'pending_deletion'));

UPDATE accounts SET status = CASE WHEN active = 1 THEN 'active' ELSE 'disabled' END;

CREATE INDEX accounts_status ON accounts(status, name COLLATE NOCASE);
