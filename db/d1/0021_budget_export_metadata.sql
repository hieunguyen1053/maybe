ALTER TABLE budgets ADD COLUMN id TEXT NOT NULL DEFAULT '';
ALTER TABLE budgets ADD COLUMN family_id TEXT NOT NULL DEFAULT '1';
ALTER TABLE budgets ADD COLUMN start_date TEXT NOT NULL DEFAULT '';
ALTER TABLE budgets ADD COLUMN end_date TEXT NOT NULL DEFAULT '';
ALTER TABLE budgets ADD COLUMN currency TEXT NOT NULL DEFAULT 'VND';
ALTER TABLE budgets ADD COLUMN created_at TEXT NOT NULL DEFAULT '';
ALTER TABLE budgets ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';

UPDATE budgets SET id=lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',abs(random())%4+1,1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6))),
  start_date=month||'-01',
  end_date=date(month||'-01','start of month','+1 month','-1 day'),
  created_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
  updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now');
CREATE UNIQUE INDEX budgets_rails_id ON budgets(id);

ALTER TABLE budget_categories ADD COLUMN id TEXT NOT NULL DEFAULT '';
ALTER TABLE budget_categories ADD COLUMN currency TEXT NOT NULL DEFAULT 'VND';
ALTER TABLE budget_categories ADD COLUMN created_at TEXT NOT NULL DEFAULT '';
ALTER TABLE budget_categories ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';

UPDATE budget_categories SET id=lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',abs(random())%4+1,1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6))),
  created_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
  updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now');
CREATE UNIQUE INDEX budget_categories_rails_id ON budget_categories(id);
