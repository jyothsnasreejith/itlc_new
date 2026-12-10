-- Run once for existing tour_registrations tables.
-- Stores the per-room breakdown (adults, sharing type, children) as JSON
-- so a registration can cover multiple independently-priced rooms.
ALTER TABLE tour_registrations
    ADD COLUMN rooms_json JSON NULL;
