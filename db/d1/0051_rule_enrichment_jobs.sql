CREATE TABLE jobs_updated (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('import', 'revert', 'rule', 'rebuild', 'account_delete', 'auto_categorize', 'auto_detect_merchants')),
  ref TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending', 'running', 'complete', 'failed')),
  cursor TEXT NOT NULL DEFAULT '',
  lease INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  payload TEXT
) STRICT;
INSERT INTO jobs_updated (id, kind, ref, state, cursor, lease, error, attempts, created_at, payload)
  SELECT id, kind, ref, state, cursor, lease, error, attempts, created_at, payload FROM jobs;
DROP TABLE jobs;
ALTER TABLE jobs_updated RENAME TO jobs;
CREATE INDEX jobs_ready ON jobs(state, lease);
CREATE UNIQUE INDEX jobs_import_running ON jobs(ref)
  WHERE kind IN ('import', 'revert') AND state IN ('pending', 'running');
CREATE UNIQUE INDEX jobs_account_delete_running ON jobs(ref)
  WHERE kind = 'account_delete' AND state IN ('pending', 'running');
