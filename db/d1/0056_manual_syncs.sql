ALTER TABLE jobs ADD COLUMN sync_scope TEXT CHECK(sync_scope IN ('account','family'));
ALTER TABLE jobs ADD COLUMN sync_family_id TEXT;
ALTER TABLE jobs ADD COLUMN sync_parent_id TEXT REFERENCES jobs(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX jobs_active_manual_sync ON jobs(sync_family_id,sync_scope,ref)
  WHERE sync_scope IS NOT NULL AND state IN ('pending','running');
CREATE INDEX jobs_manual_sync_children ON jobs(sync_parent_id,state) WHERE sync_parent_id IS NOT NULL;

-- Root requests invalidate the balance snapshot. Child and terminal transitions
-- change the rendered status and can reuse a snapshot of the same ledger.
CREATE TRIGGER manual_sync_queued AFTER INSERT ON jobs
WHEN NEW.sync_scope IS NOT NULL
BEGIN
  UPDATE snapshots SET revision=revision+1 WHERE NEW.sync_parent_id IS NOT NULL
    AND revision=(SELECT revision FROM ledger_revision WHERE id=1);
  UPDATE ledger_revision SET revision=revision+1 WHERE id=1;
END;

CREATE TRIGGER manual_sync_finalized AFTER UPDATE OF state ON jobs
WHEN NEW.sync_scope IS NOT NULL AND OLD.state IN ('pending','running') AND NEW.state IN ('complete','failed')
BEGIN
  UPDATE snapshots SET revision=revision+1 WHERE revision=(SELECT revision FROM ledger_revision WHERE id=1);
  UPDATE ledger_revision SET revision=revision+1 WHERE id=1;
END;
