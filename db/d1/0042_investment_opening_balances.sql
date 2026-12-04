-- Rebuild reports that cached the legacy opening-day investment balance.
UPDATE ledger_revision SET revision=revision+1 WHERE id=1;
