ALTER TABLE transfers ADD COLUMN payment_type TEXT NOT NULL DEFAULT 'funds_movement' CHECK(payment_type IN ('funds_movement','cc_payment','loan_payment'));
ALTER TABLE transfers ADD COLUMN notes TEXT;
