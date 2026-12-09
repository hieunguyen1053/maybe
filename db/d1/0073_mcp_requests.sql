CREATE TABLE mcp_requests (
  family_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  request_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  result_id TEXT NOT NULL,
  PRIMARY KEY (family_id, tool, request_id)
) STRICT;

CREATE INDEX mcp_requests_result ON mcp_requests (family_id, result_id);
