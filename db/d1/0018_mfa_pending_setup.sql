ALTER TABLE users ADD COLUMN otp_required INTEGER NOT NULL DEFAULT 0 CHECK(otp_required IN (0,1));

UPDATE users SET otp_required=1 WHERE otp_secret IS NOT NULL;
