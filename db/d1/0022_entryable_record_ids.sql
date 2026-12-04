ALTER TABLE entries ADD COLUMN transaction_id TEXT;
ALTER TABLE entries ADD COLUMN trade_id TEXT;
ALTER TABLE entries ADD COLUMN valuation_id TEXT;

UPDATE entries SET transaction_id=lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',abs(random())%4+1,1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6)))
WHERE kind IN ('transaction','transfer');
UPDATE entries SET trade_id=lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',abs(random())%4+1,1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6)))
WHERE kind='trade';
UPDATE entries SET valuation_id=lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',abs(random())%4+1,1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6)))
WHERE kind='valuation';

CREATE UNIQUE INDEX entries_transaction_id ON entries(transaction_id) WHERE transaction_id IS NOT NULL;
CREATE UNIQUE INDEX entries_trade_id ON entries(trade_id) WHERE trade_id IS NOT NULL;
CREATE UNIQUE INDEX entries_valuation_id ON entries(valuation_id) WHERE valuation_id IS NOT NULL;
