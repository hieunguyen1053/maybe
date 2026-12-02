ALTER TABLE imports ADD COLUMN updated_at TEXT;

UPDATE imports SET updated_at = COALESCE((
  SELECT strftime('%Y-%m-%dT%H:%M:%fZ', MAX(j.created_at), 'unixepoch')
  FROM jobs j WHERE j.ref=imports.id AND j.kind IN ('import','revert')
), created_at);

CREATE TRIGGER imports_history_insert AFTER INSERT ON imports
WHEN NEW.updated_at IS NULL
BEGIN
  UPDATE imports SET updated_at=NEW.created_at WHERE id=NEW.id;
END;

CREATE TRIGGER imports_history_update
AFTER UPDATE OF filename,status,headers,mapping,account_id,row_count,processed,error,failure_kind ON imports
WHEN NEW.updated_at IS OLD.updated_at AND (
  NEW.filename IS NOT OLD.filename OR NEW.status IS NOT OLD.status OR NEW.headers IS NOT OLD.headers OR
  NEW.mapping IS NOT OLD.mapping OR NEW.account_id IS NOT OLD.account_id OR NEW.row_count IS NOT OLD.row_count OR
  NEW.processed IS NOT OLD.processed OR NEW.error IS NOT OLD.error OR NEW.failure_kind IS NOT OLD.failure_kind
)
BEGIN
  UPDATE imports SET updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=NEW.id;
END;

DROP VIEW visible_accounts;
CREATE VIEW visible_accounts AS
  SELECT a.* FROM accounts a LEFT JOIN imports i ON a.import_id=i.id
  WHERE (a.import_id IS NULL OR i.status='complete' OR (i.status='failed' AND i.failure_kind='revert'))
    AND a.deletion_status='active';

DROP VIEW ledger;
CREATE VIEW ledger AS
  SELECT e.* FROM entries e JOIN accounts a ON e.account_id=a.id LEFT JOIN imports i ON e.import_id=i.id
  WHERE (e.import_id IS NULL OR i.status='complete' OR (i.status='failed' AND i.failure_kind='revert'))
    AND a.deletion_status='active';

UPDATE ledger_revision SET revision=revision+1 WHERE id=1;
