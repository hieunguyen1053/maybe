ALTER TABLE accounts ADD COLUMN locked_attributes TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(locked_attributes));
