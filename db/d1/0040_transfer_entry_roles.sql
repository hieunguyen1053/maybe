ALTER TABLE transfers ADD COLUMN inflow_entry_id TEXT;
ALTER TABLE transfers ADD COLUMN outflow_entry_id TEXT;

UPDATE transfers SET
  inflow_entry_id=(SELECT id FROM entries WHERE transfer_id=transfers.id
    AND amount_key<'10000000000000000000' ORDER BY id LIMIT 1),
  outflow_entry_id=(SELECT id FROM entries WHERE transfer_id=transfers.id
    AND amount_key>='10000000000000000000' ORDER BY id LIMIT 1);
