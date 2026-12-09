ALTER TABLE import_rows ADD COLUMN edits TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(edits) AND json_type(edits)='object');
