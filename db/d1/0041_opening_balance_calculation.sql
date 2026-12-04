-- Rebuild cached reports with the opening valuation and per-entry FX rounding.
UPDATE ledger_revision SET revision=revision+1 WHERE id=1;
