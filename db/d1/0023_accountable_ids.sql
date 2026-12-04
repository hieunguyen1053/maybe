ALTER TABLE accounts ADD COLUMN accountable_id TEXT NOT NULL DEFAULT '';

UPDATE accounts SET accountable_id=lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',abs(random())%4+1,1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6)))
WHERE accountable_id='';

CREATE UNIQUE INDEX accounts_accountable_id ON accounts(accountable_id);
