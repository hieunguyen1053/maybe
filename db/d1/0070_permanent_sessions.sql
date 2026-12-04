-- Existing Worker sessions were created with a 30-day lifetime. Preserve their
-- original creation time and extend them to Rails' permanent-cookie lifetime.
UPDATE sessions SET expires_at=expires_at-2592000+631139040;
