-- Invalidate cached chart points that have no starting balance.
UPDATE ledger_revision SET revision=revision+1 WHERE id=1;
