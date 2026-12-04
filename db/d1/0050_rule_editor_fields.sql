CREATE TABLE rules_with_editor_fields (
  id TEXT PRIMARY KEY,
  name TEXT,
  conditions TEXT NOT NULL CHECK(json_valid(conditions)),
  action TEXT NOT NULL CHECK(json_valid(action)),
  active INTEGER NOT NULL DEFAULT 0 CHECK(active IN (0,1)),
  effective_date TEXT,
  family_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT '',
  resource_type TEXT NOT NULL DEFAULT 'transaction' CHECK(resource_type='transaction')
) STRICT;

INSERT INTO rules_with_editor_fields(id,name,conditions,action,active,effective_date,family_id,created_at,updated_at)
  SELECT id,CASE WHEN trim(name)<>'' THEN name END,conditions,action,active,
    NULLIF(effective_date,'1900-01-01'),family_id,created_at,updated_at FROM rules;

DROP TABLE rules;
ALTER TABLE rules_with_editor_fields RENAME TO rules;
CREATE INDEX rules_family ON rules(family_id);
CREATE TRIGGER rules_family_id_insert AFTER INSERT ON rules
WHEN NEW.family_id=''
BEGIN
  UPDATE rules SET family_id=(SELECT family_id FROM family_preferences WHERE id=1) WHERE id=NEW.id;
END;
