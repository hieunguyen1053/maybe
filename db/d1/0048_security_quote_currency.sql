DROP VIEW market_prices;

CREATE TABLE security_prices_with_currency (
  security_id TEXT NOT NULL REFERENCES securities(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  currency TEXT NOT NULL CHECK(length(currency)=3),
  price TEXT NOT NULL,
  PRIMARY KEY(security_id,date,currency)
) STRICT;
INSERT INTO security_prices_with_currency(security_id,date,currency,price)
  SELECT p.security_id,p.date,s.currency,p.price FROM security_prices p JOIN securities s ON s.id=p.security_id ORDER BY p.rowid;
DROP TABLE security_prices;
ALTER TABLE security_prices_with_currency RENAME TO security_prices;

CREATE TABLE import_prices_with_currency (
  import_id TEXT NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
  security_id TEXT NOT NULL REFERENCES securities(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  currency TEXT NOT NULL CHECK(length(currency)=3),
  price TEXT NOT NULL,
  PRIMARY KEY(import_id,security_id,date,currency)
) STRICT;
INSERT INTO import_prices_with_currency(import_id,security_id,date,currency,price)
  SELECT p.import_id,p.security_id,p.date,s.currency,p.price FROM import_prices p JOIN securities s ON s.id=p.security_id ORDER BY p.rowid;
DROP TABLE import_prices;
ALTER TABLE import_prices_with_currency RENAME TO import_prices;

CREATE VIEW market_prices AS
  WITH observations AS (
    SELECT security_id,date,currency,price,1 AS priority,'' AS version,rowid AS observed FROM security_prices
    UNION ALL
    SELECT p.security_id,p.date,p.currency,p.price,0,i.created_at || i.id,p.rowid
      FROM import_prices p JOIN imports i ON i.id=p.import_id WHERE i.status='complete'
  ), ranked_observations AS (
    SELECT *,ROW_NUMBER() OVER (
      PARTITION BY security_id,date,currency ORDER BY priority DESC,version DESC,observed
    ) AS currency_rank FROM observations
  )
  SELECT security_id,date,currency,price,ROW_NUMBER() OVER (
    PARTITION BY security_id,date ORDER BY priority DESC,version DESC,currency,observed
  ) AS quote_rank
  FROM ranked_observations WHERE currency_rank=1;

UPDATE ledger_revision SET revision=revision+1 WHERE id=1;
