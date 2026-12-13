-- Run once for existing event_registrations tables.
-- Adds a field capturing the ITLC member name who referred/invited the guest.
ALTER TABLE event_registrations
    ADD COLUMN guest_itlc_member_name VARCHAR(255) NULL;
