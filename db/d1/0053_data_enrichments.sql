CREATE TABLE data_enrichments (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',(random() & 3)+1,1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6)))),
  enrichable_type TEXT NOT NULL,
  enrichable_id TEXT NOT NULL,
  source TEXT NOT NULL,
  attribute_name TEXT NOT NULL,
  value TEXT NOT NULL CHECK(json_valid(value)),
  metadata TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(metadata)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(enrichable_id,enrichable_type,source,attribute_name)
) STRICT;
CREATE INDEX data_enrichments_target ON data_enrichments(enrichable_type,enrichable_id);
