CREATE TABLE rule_action_scope (
  job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  action_index INTEGER NOT NULL,
  entry_id TEXT NOT NULL,
  PRIMARY KEY(job_id, action_index, entry_id)
) STRICT;
