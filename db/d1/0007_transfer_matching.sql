ALTER TABLE transfers ADD COLUMN status TEXT NOT NULL DEFAULT 'confirmed' CHECK(status IN ('pending','confirmed'));
ALTER TABLE transfers ADD COLUMN source TEXT NOT NULL DEFAULT 'manual' CHECK(source IN ('manual','match'));
CREATE TABLE rejected_transfers (
  inflow_entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  outflow_entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  PRIMARY KEY(inflow_entry_id,outflow_entry_id)
) STRICT;
