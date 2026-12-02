-- Run once for existing tour_registrations tables.
ALTER TABLE tour_registrations
    ADD COLUMN payment_status VARCHAR(50) NOT NULL DEFAULT 'not_required',
    ADD COLUMN payment_id VARCHAR(100) NULL;
