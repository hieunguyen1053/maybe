ALTER TABLE family_preferences ADD COLUMN family_id TEXT NOT NULL DEFAULT '';
UPDATE family_preferences SET family_id=lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',abs(random())%4+1,1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6)))
  WHERE family_id='';
CREATE UNIQUE INDEX family_preferences_family_id ON family_preferences(family_id);

ALTER TABLE accounts ADD COLUMN family_id TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN family_id TEXT NOT NULL DEFAULT '';
ALTER TABLE rules ADD COLUMN family_id TEXT NOT NULL DEFAULT '';
ALTER TABLE imports ADD COLUMN family_id TEXT NOT NULL DEFAULT '';
ALTER TABLE family_exports ADD COLUMN family_id TEXT NOT NULL DEFAULT '';

UPDATE accounts SET family_id=(SELECT family_id FROM family_preferences WHERE id=1);
UPDATE users SET family_id=(SELECT family_id FROM family_preferences WHERE id=1);
UPDATE rules SET family_id=(SELECT family_id FROM family_preferences WHERE id=1);
UPDATE imports SET family_id=(SELECT family_id FROM family_preferences WHERE id=1);
UPDATE family_exports SET family_id=(SELECT family_id FROM family_preferences WHERE id=1);
UPDATE categories SET family_id=(SELECT family_id FROM family_preferences WHERE id=1);
UPDATE tags SET family_id=(SELECT family_id FROM family_preferences WHERE id=1);
UPDATE merchants SET family_id=(SELECT family_id FROM family_preferences WHERE id=1);
UPDATE budgets SET family_id=(SELECT family_id FROM family_preferences WHERE id=1);

CREATE INDEX accounts_family ON accounts(family_id);
CREATE INDEX users_family ON users(family_id);
CREATE INDEX rules_family ON rules(family_id);
CREATE INDEX imports_family ON imports(family_id);
CREATE INDEX family_exports_family ON family_exports(family_id);
CREATE INDEX categories_family ON categories(family_id);
CREATE INDEX tags_family ON tags(family_id);
CREATE INDEX merchants_family ON merchants(family_id);
CREATE INDEX budgets_family ON budgets(family_id);

CREATE TRIGGER accounts_family_id_insert AFTER INSERT ON accounts
WHEN NEW.family_id=''
BEGIN
  UPDATE accounts SET family_id=(SELECT family_id FROM family_preferences WHERE id=1) WHERE id=NEW.id;
END;
CREATE TRIGGER users_family_id_insert AFTER INSERT ON users
WHEN NEW.family_id=''
BEGIN
  UPDATE users SET family_id=(SELECT family_id FROM family_preferences WHERE id=1) WHERE id=NEW.id;
END;
CREATE TRIGGER rules_family_id_insert AFTER INSERT ON rules
WHEN NEW.family_id=''
BEGIN
  UPDATE rules SET family_id=(SELECT family_id FROM family_preferences WHERE id=1) WHERE id=NEW.id;
END;
CREATE TRIGGER imports_family_id_insert AFTER INSERT ON imports
WHEN NEW.family_id=''
BEGIN
  UPDATE imports SET family_id=(SELECT family_id FROM family_preferences WHERE id=1) WHERE id=NEW.id;
END;
CREATE TRIGGER family_exports_family_id_insert AFTER INSERT ON family_exports
WHEN NEW.family_id=''
BEGIN
  UPDATE family_exports SET family_id=(SELECT family_id FROM family_preferences WHERE id=1) WHERE id=NEW.id;
END;
CREATE TRIGGER categories_family_id_insert AFTER INSERT ON categories
WHEN NEW.family_id IN ('','1')
BEGIN
  UPDATE categories SET family_id=(SELECT family_id FROM family_preferences WHERE id=1) WHERE id=NEW.id;
END;
CREATE TRIGGER tags_family_id_insert AFTER INSERT ON tags
WHEN NEW.family_id IN ('','1')
BEGIN
  UPDATE tags SET family_id=(SELECT family_id FROM family_preferences WHERE id=1) WHERE id=NEW.id;
END;
CREATE TRIGGER merchants_family_id_insert AFTER INSERT ON merchants
WHEN NEW.family_id IN ('','1')
BEGIN
  UPDATE merchants SET family_id=(SELECT family_id FROM family_preferences WHERE id=1) WHERE id=NEW.id;
END;
CREATE TRIGGER budgets_family_id_insert AFTER INSERT ON budgets
WHEN NEW.family_id IN ('','1')
BEGIN
  UPDATE budgets SET family_id=(SELECT family_id FROM family_preferences WHERE id=1) WHERE month=NEW.month;
END;
