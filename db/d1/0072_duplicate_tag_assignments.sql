CREATE TABLE entry_tags_updated (
  id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  entry_id TEXT NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE
) STRICT;

INSERT INTO entry_tags_updated(entry_id,tag_id)
  SELECT entry_id,tag_id FROM entry_tags;

DROP TABLE entry_tags;
ALTER TABLE entry_tags_updated RENAME TO entry_tags;

CREATE INDEX entry_tags_entry ON entry_tags(entry_id,tag_id);
CREATE INDEX entry_tags_tag ON entry_tags(tag_id,entry_id);
