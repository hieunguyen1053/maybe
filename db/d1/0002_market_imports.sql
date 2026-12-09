CREATE TABLE import_rates (
  import_id TEXT NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
  from_currency TEXT NOT NULL,
  to_currency TEXT NOT NULL,
  date TEXT NOT NULL,
  rate TEXT NOT NULL,
  PRIMARY KEY(import_id, from_currency, to_currency, date)
) STRICT;
CREATE TABLE import_prices (
  import_id TEXT NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
  security_id TEXT NOT NULL REFERENCES securities(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  price TEXT NOT NULL,
  PRIMARY KEY(import_id, security_id, date)
) STRICT;
CREATE VIEW market_rates AS
  SELECT from_currency, to_currency, date, rate FROM (
    SELECT from_currency,to_currency,date,rate, ROW_NUMBER() OVER (
      PARTITION BY from_currency,to_currency,date ORDER BY priority DESC, version DESC) AS priority_order
    FROM (
      SELECT from_currency,to_currency,date,rate,1 AS priority,'' AS version FROM exchange_rates
      UNION ALL
      SELECT r.from_currency,r.to_currency,r.date,r.rate,0,i.created_at || i.id
        FROM import_rates r JOIN imports i ON i.id = r.import_id WHERE i.status = 'complete'
    )
  ) WHERE priority_order = 1;
CREATE VIEW market_prices AS
  SELECT security_id,date,price FROM (
    SELECT security_id,date,price,ROW_NUMBER() OVER (
      PARTITION BY security_id,date ORDER BY priority DESC, version DESC) AS priority_order
    FROM (
      SELECT security_id,date,price,1 AS priority,'' AS version FROM security_prices
      UNION ALL
      SELECT p.security_id,p.date,p.price,0,i.created_at || i.id
        FROM import_prices p JOIN imports i ON i.id=p.import_id WHERE i.status = 'complete'
    )
  ) WHERE priority_order = 1;
ALTER TABLE jobs ADD COLUMN payload TEXT;
CREATE UNIQUE INDEX jobs_import_running ON jobs(ref) WHERE kind IN ('import','revert') AND state IN ('pending','running');
CREATE UNIQUE INDEX entries_valuation_date ON entries(account_id,date) WHERE kind = 'valuation';
