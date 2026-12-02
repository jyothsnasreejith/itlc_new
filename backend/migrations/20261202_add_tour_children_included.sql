-- Run once for existing tour_registrations tables.
ALTER TABLE tour_registrations
    ADD COLUMN children_included TINYINT(1) NOT NULL DEFAULT 0;
