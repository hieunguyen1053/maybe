ALTER TABLE budgets ADD COLUMN initialized INTEGER NOT NULL DEFAULT 0 CHECK(initialized IN (0, 1));
UPDATE budgets SET initialized=1;
