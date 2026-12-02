CREATE TABLE budgets_with_optional_amounts (
  month TEXT PRIMARY KEY,
  expected_income TEXT,
  budgeted_spending TEXT,
  initialized INTEGER GENERATED ALWAYS AS (budgeted_spending IS NOT NULL) VIRTUAL,
  id TEXT NOT NULL DEFAULT '',
  family_id TEXT NOT NULL DEFAULT '1',
  start_date TEXT NOT NULL DEFAULT '',
  end_date TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'VND',
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT ''
) STRICT;

INSERT INTO budgets_with_optional_amounts(month,expected_income,budgeted_spending,id,family_id,start_date,end_date,currency,created_at,updated_at)
  SELECT month,
    CASE WHEN initialized=1 OR CAST(expected_income AS REAL)<>0 THEN expected_income END,
    CASE WHEN initialized=1 THEN budgeted_spending END,
    id,family_id,start_date,end_date,currency,created_at,updated_at
  FROM budgets;

CREATE TABLE budget_categories_with_optional_budget (
  month TEXT NOT NULL REFERENCES budgets_with_optional_amounts(month) ON DELETE CASCADE,
  category_id TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  amount TEXT NOT NULL,
  id TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'VND',
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  PRIMARY KEY(month,category_id)
) STRICT;

INSERT INTO budget_categories_with_optional_budget(month,category_id,amount,id,currency,created_at,updated_at)
  SELECT month,category_id,amount,id,currency,created_at,updated_at FROM budget_categories;

DROP TABLE budget_categories;
DROP TABLE budgets;
ALTER TABLE budgets_with_optional_amounts RENAME TO budgets;
ALTER TABLE budget_categories_with_optional_budget RENAME TO budget_categories;

CREATE UNIQUE INDEX budgets_rails_id ON budgets(id);
CREATE INDEX budgets_family ON budgets(family_id);
CREATE UNIQUE INDEX budget_categories_rails_id ON budget_categories(id);

CREATE TRIGGER budgets_family_id_insert AFTER INSERT ON budgets
WHEN NEW.family_id IN ('','1')
BEGIN
  UPDATE budgets SET family_id=(SELECT family_id FROM family_preferences WHERE id=1) WHERE month=NEW.month;
END;
