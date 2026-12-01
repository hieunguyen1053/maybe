CREATE TABLE family_exports (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','processing','completed','failed')),
  size INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
) STRICT;
CREATE INDEX family_exports_order ON family_exports(created_at DESC, id);
CREATE TABLE family_export_chunks (
  export_id TEXT NOT NULL REFERENCES family_exports(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  contents BLOB NOT NULL,
  PRIMARY KEY(export_id, position)
) STRICT;
