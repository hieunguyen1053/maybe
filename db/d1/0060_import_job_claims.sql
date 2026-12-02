CREATE VIEW import_job_claims AS
  SELECT j.id,j.lease,j.cursor,j.attempts
  FROM jobs j JOIN imports i ON i.id=j.ref
  WHERE j.state='running' AND j.lease>unixepoch()
    AND i.family_id=(SELECT family_id FROM family_preferences WHERE id=1)
    AND ((j.kind='import' AND i.status='processing') OR (j.kind='revert' AND i.status='reverting'));

-- The first statement of a D1 batch can assert ownership without storing a row.
CREATE TRIGGER check_import_job_claim INSTEAD OF INSERT ON import_job_claims
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM import_job_claims c
    WHERE c.id=NEW.id AND c.lease=NEW.lease AND c.cursor=NEW.cursor AND c.attempts=NEW.attempts
  ) THEN RAISE(ABORT,'Import job lost its claim') END;
END;
