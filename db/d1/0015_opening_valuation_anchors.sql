ALTER TABLE entries ADD COLUMN valuation_type TEXT
  CHECK(valuation_type IN ('reconciliation','opening_anchor','current_anchor'));
UPDATE entries SET valuation_type='reconciliation' WHERE kind='valuation' AND valuation_type IS NULL;

INSERT INTO entries(
  id,account_id,kind,date,name,amount,amount_key,currency,notes,category_id,merchant_id,transfer_id,security_id,
  quantity,price,import_id,excluded,category_locked,merchant_locked,created_at,updated_at,valuation_type
)
SELECT a.id || ':opening',a.id,'valuation',a.opening_date,
  CASE a.type
    WHEN 'property' THEN 'Original purchase price'
    WHEN 'vehicle' THEN 'Original purchase price'
    WHEN 'loan' THEN 'Original principal'
    WHEN 'investment' THEN 'Opening account value'
    WHEN 'crypto' THEN 'Opening account value'
    WHEN 'other_asset' THEN 'Opening account value'
    ELSE 'Opening balance'
  END,
  a.opening_balance,'10000000000000000000',a.currency,NULL,NULL,NULL,NULL,NULL,NULL,NULL,a.import_id,0,0,0,a.created_at,a.created_at,'opening_anchor'
FROM accounts a LEFT JOIN imports i ON i.id=a.import_id
WHERE a.deletion_status='active' AND (a.import_id IS NULL OR i.status='complete')
  AND NOT EXISTS(SELECT 1 FROM entries e WHERE e.account_id=a.id AND e.kind='valuation' AND e.date=a.opening_date);

UPDATE ledger_revision SET revision=revision+1 WHERE id=1;
