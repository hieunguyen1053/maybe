CREATE TABLE family_preferences (
  id INTEGER PRIMARY KEY CHECK(id=1),
  name TEXT NOT NULL DEFAULT 'My Household',
  currency TEXT NOT NULL DEFAULT 'VND' CHECK(length(currency)=3),
  locale TEXT NOT NULL DEFAULT 'en',
  timezone TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
  date_format TEXT NOT NULL DEFAULT '%m-%d-%Y',
  country TEXT NOT NULL DEFAULT 'VN'
) STRICT;
INSERT INTO family_preferences(id,name,currency,locale,timezone,date_format,country)
  VALUES(1,'My Household','VND','en','Asia/Ho_Chi_Minh','%m-%d-%Y','VN');

ALTER TABLE users ADD COLUMN goals TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(goals));
ALTER TABLE users ADD COLUMN set_onboarding_preferences_at TEXT;
ALTER TABLE users ADD COLUMN set_onboarding_goals_at TEXT;
ALTER TABLE users ADD COLUMN onboarded_at TEXT;
UPDATE users SET onboarded_at=created_at WHERE onboarded_at IS NULL;
