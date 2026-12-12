-- Switch tour pricing to flat Single/Shared(per member)/Family amounts, and
-- add bank-transfer payment slip support (replaces Razorpay).
-- single_rate: single-occupancy flat rate. triple_rate: per-member sharing rate.
-- four_rate: family-occupancy flat rate. double_rate is unused (kept for schema compatibility).

ALTER TABLE tour_registrations ADD COLUMN payment_slip_url VARCHAR(500) NULL;

UPDATE tour_pricing SET single_rate = 6000, triple_rate = 4500, four_rate = 8000 WHERE audience = 'member';
UPDATE tour_pricing SET single_rate = 10000, triple_rate = 4500, four_rate = 17000 WHERE audience = 'guest';
