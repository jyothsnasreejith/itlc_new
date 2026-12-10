-- Run once for existing tour_registrations tables.
-- Allows a non-ITLC-member guest to register for the tour: member_id becomes
-- optional, and guest-only profile fields are added.
-- Split into two statements: MySQL validates the new constraint name before
-- applying the drop when both are in one ALTER TABLE, so a same-named
-- DROP + ADD FOREIGN KEY in one statement fails with a duplicate-name error.
ALTER TABLE tour_registrations
    MODIFY COLUMN member_id VARCHAR(36) NULL,
    DROP FOREIGN KEY fk_tour_registration_member,
    ADD COLUMN is_guest TINYINT(1) NOT NULL DEFAULT 0,
    ADD COLUMN guest_age INT NULL,
    ADD COLUMN guest_company VARCHAR(255) NULL,
    ADD COLUMN guest_designation VARCHAR(255) NULL;

ALTER TABLE tour_registrations
    ADD CONSTRAINT fk_tour_registration_member FOREIGN KEY (member_id) REFERENCES members (id) ON DELETE CASCADE;
