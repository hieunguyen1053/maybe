ALTER TABLE entries ADD COLUMN trade_currency TEXT CHECK (trade_currency IS NULL OR length(trade_currency) = 3);

UPDATE entries SET trade_currency = currency WHERE kind = 'trade';
