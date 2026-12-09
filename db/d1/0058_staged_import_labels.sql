-- Imported entries and their new labels become visible in the publish transaction.
CREATE TABLE import_entry_labels (
  entry_id TEXT PRIMARY KEY REFERENCES entries(id) ON DELETE CASCADE,
  category_name TEXT,
  tags TEXT NOT NULL CHECK(json_valid(tags))
) STRICT;
