CREATE TRIGGER entries_delete_transfer AFTER DELETE ON entries
WHEN OLD.transfer_id IS NOT NULL
BEGIN
  DELETE FROM transfers WHERE id=OLD.transfer_id;
END;

-- Removing a transaction destroys its transfer association. The other
-- transaction keeps its Rails kind and its own timestamps.
CREATE TRIGGER transfers_detach_entries BEFORE DELETE ON transfers
BEGIN
  UPDATE entries SET kind='transaction',transfer_id=NULL WHERE transfer_id=OLD.id;
END;

DROP TRIGGER entries_transaction_timestamps_update;
CREATE TRIGGER entries_transaction_timestamps_update AFTER UPDATE ON entries
WHEN NEW.kind IN ('transaction','transfer') AND NEW.transaction_updated_at IS OLD.transaction_updated_at AND (
  OLD.kind NOT IN ('transaction','transfer') OR NEW.transaction_kind IS NOT OLD.transaction_kind OR
  NEW.category_id IS NOT OLD.category_id OR NEW.merchant_id IS NOT OLD.merchant_id OR
  NEW.category_locked IS NOT OLD.category_locked OR NEW.merchant_locked IS NOT OLD.merchant_locked OR
  NEW.tag_locked IS NOT OLD.tag_locked)
BEGIN
  UPDATE entries SET transaction_updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=NEW.id;
END;
