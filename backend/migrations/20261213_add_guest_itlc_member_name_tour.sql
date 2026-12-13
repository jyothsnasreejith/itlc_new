-- Run once for existing tour_registrations tables.
-- Adds a field capturing the ITLC member name who referred/invited the guest.
ALTER TABLE tour_registrations
    ADD COLUMN guest_itlc_member_name VARCHAR(255) NULL;
