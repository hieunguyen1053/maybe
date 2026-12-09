ALTER TABLE imports ADD COLUMN failure_kind TEXT CHECK(failure_kind IN ('import','revert'));
