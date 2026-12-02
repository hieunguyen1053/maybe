ALTER TABLE entries ADD COLUMN transaction_kind TEXT NOT NULL DEFAULT 'standard'
  CHECK(transaction_kind IN ('standard','funds_movement','cc_payment','loan_payment','one_time'));

UPDATE entries SET transaction_kind=CASE
  WHEN kind='transfer' AND amount_key>'10000000000000000000'
    THEN COALESCE((SELECT payment_type FROM transfers WHERE id=entries.transfer_id),'funds_movement')
  WHEN kind='transfer' THEN 'funds_movement'
  ELSE 'standard'
END;

CREATE INDEX entries_transaction_kind_date ON entries(transaction_kind,date,id);
