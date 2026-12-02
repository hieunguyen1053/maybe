-- Rails accountable IDs are scoped by their polymorphic type.
DROP INDEX accounts_accountable_id;
CREATE INDEX accounts_accountable_type_id ON accounts(type,accountable_id);

ALTER TABLE family_exports ADD COLUMN lease_token TEXT;
ALTER TABLE family_exports ADD COLUMN lease_until INTEGER NOT NULL DEFAULT 0;
ALTER TABLE family_exports ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
CREATE INDEX family_exports_queue ON family_exports(family_id,status,lease_until,created_at);

-- A Rails import publishes its account and entry rows in one transaction.
CREATE VIEW export_accounts AS
  SELECT a.* FROM accounts a LEFT JOIN imports i ON i.id=a.import_id
  WHERE a.import_id IS NULL OR i.status IN ('complete','reverting') OR (i.status='failed' AND i.failure_kind='revert');
CREATE VIEW export_entries AS
  SELECT e.* FROM entries e JOIN export_accounts a ON a.id=e.account_id LEFT JOIN imports i ON i.id=e.import_id
  WHERE e.import_id IS NULL OR i.status IN ('complete','reverting') OR (i.status='failed' AND i.failure_kind='revert');

-- Budget edits participate in the same revision check as ledger edits.
CREATE TRIGGER budget_export_revision_insert AFTER INSERT ON budgets BEGIN
  UPDATE ledger_revision SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER budget_export_revision_update AFTER UPDATE ON budgets BEGIN
  UPDATE ledger_revision SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER budget_export_revision_delete AFTER DELETE ON budgets BEGIN
  UPDATE ledger_revision SET revision=revision+1 WHERE id=1;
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
