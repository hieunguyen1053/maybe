ALTER TABLE users ADD COLUMN rule_prompts_disabled INTEGER NOT NULL DEFAULT 0 CHECK(rule_prompts_disabled IN (0,1));
ALTER TABLE users ADD COLUMN rule_prompt_dismissed_at TEXT;
