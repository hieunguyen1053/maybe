ALTER TABLE entries ADD COLUMN transaction_created_at TEXT;
ALTER TABLE entries ADD COLUMN transaction_updated_at TEXT;
ALTER TABLE entries ADD COLUMN trade_created_at TEXT;
ALTER TABLE entries ADD COLUMN trade_updated_at TEXT;
ALTER TABLE entries ADD COLUMN valuation_created_at TEXT;
ALTER TABLE entries ADD COLUMN valuation_updated_at TEXT;

UPDATE entries SET transaction_created_at=created_at,transaction_updated_at=updated_at
  WHERE kind IN ('transaction','transfer');
UPDATE entries SET trade_created_at=created_at,trade_updated_at=updated_at WHERE kind='trade';
UPDATE entries SET valuation_created_at=created_at,valuation_updated_at=updated_at WHERE kind='valuation';

CREATE TRIGGER entries_transaction_timestamps_insert AFTER INSERT ON entries
WHEN NEW.kind IN ('transaction','transfer')
BEGIN
  UPDATE entries SET transaction_created_at=COALESCE(NEW.transaction_created_at,NEW.created_at),
    transaction_updated_at=COALESCE(NEW.transaction_updated_at,NEW.updated_at) WHERE id=NEW.id;
END;
CREATE TRIGGER entries_trade_timestamps_insert AFTER INSERT ON entries
WHEN NEW.kind='trade'
BEGIN
  UPDATE entries SET trade_created_at=COALESCE(NEW.trade_created_at,NEW.created_at),
    trade_updated_at=COALESCE(NEW.trade_updated_at,NEW.updated_at) WHERE id=NEW.id;
END;
CREATE TRIGGER entries_valuation_timestamps_insert AFTER INSERT ON entries
WHEN NEW.kind='valuation'
BEGIN
  UPDATE entries SET valuation_created_at=COALESCE(NEW.valuation_created_at,NEW.created_at),
    valuation_updated_at=COALESCE(NEW.valuation_updated_at,NEW.updated_at) WHERE id=NEW.id;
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
CREATE TRIGGER entries_trade_timestamps_update AFTER UPDATE ON entries
WHEN NEW.kind='trade' AND NEW.trade_updated_at IS OLD.trade_updated_at AND (
  NEW.kind IS NOT OLD.kind OR NEW.security_id IS NOT OLD.security_id OR
  NEW.quantity IS NOT OLD.quantity OR NEW.price IS NOT OLD.price)
BEGIN
  UPDATE entries SET trade_updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=NEW.id;
END;
CREATE TRIGGER entries_valuation_timestamps_update AFTER UPDATE ON entries
WHEN NEW.kind='valuation' AND NEW.valuation_updated_at IS OLD.valuation_updated_at AND
  NEW.valuation_type IS NOT OLD.valuation_type
BEGIN
  UPDATE entries SET valuation_updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=NEW.id;
END;
