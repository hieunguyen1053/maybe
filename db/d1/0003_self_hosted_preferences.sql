ALTER TABLE users ADD COLUMN theme TEXT NOT NULL DEFAULT 'system' CHECK(theme IN ('system','light','dark'));
ALTER TABLE users ADD COLUMN show_sidebar INTEGER NOT NULL DEFAULT 1 CHECK(show_sidebar IN (0,1));
ALTER TABLE users ADD COLUMN default_period TEXT NOT NULL DEFAULT 'last_30_days';
ALTER TABLE sessions ADD COLUMN settings TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(settings));
