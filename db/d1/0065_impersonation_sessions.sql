CREATE TABLE impersonation_sessions (
  id TEXT PRIMARY KEY,
  impersonator_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  impersonated_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','in_progress','complete','rejected')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK(impersonator_id<>impersonated_id)
) STRICT;

CREATE INDEX impersonation_sessions_impersonator ON impersonation_sessions(impersonator_id,status,created_at);
CREATE INDEX impersonation_sessions_impersonated ON impersonation_sessions(impersonated_id,status,created_at);

CREATE TABLE impersonation_session_logs (
  id TEXT PRIMARY KEY,
  impersonation_session_id TEXT NOT NULL REFERENCES impersonation_sessions(id) ON DELETE CASCADE,
  controller TEXT,
  action TEXT,
  path TEXT,
  method TEXT,
  ip_address TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX impersonation_session_logs_session ON impersonation_session_logs(impersonation_session_id,created_at,id);

ALTER TABLE sessions ADD COLUMN active_impersonator_session_id TEXT
  REFERENCES impersonation_sessions(id) ON DELETE SET NULL;
CREATE INDEX sessions_active_impersonator_session ON sessions(active_impersonator_session_id);
