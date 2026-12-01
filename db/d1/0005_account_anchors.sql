ALTER TABLE accounts ADD COLUMN subtype TEXT;
ALTER TABLE accounts ADD COLUMN details TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(details));
ALTER TABLE accounts ADD COLUMN current_anchor_balance TEXT;
ALTER TABLE accounts ADD COLUMN current_anchor_date TEXT;
