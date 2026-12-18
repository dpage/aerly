-- Migration 0062: add the 'parking' plan type (issue #198).
--
-- A booked car park: the hotel car park on arrival, or a week at an airport
-- long-stay whilst the trip happens elsewhere. Like a hotel stay or a vehicle
-- hire it is a ranged booking, and it needs no new plan_parts columns: the
-- part's starts_at is when the car is left, its ends_at when it is collected,
-- and the start address and coordinates are the car park. Booking reference
-- and cost already live on plans.
--
-- The plan type is stored on the plans table only (not plan_parts). Migration
-- 0051 last recreated this constraint; we drop and recreate it here.

ALTER TABLE plans DROP CONSTRAINT plans_type_check;
ALTER TABLE plans ADD CONSTRAINT plans_type_check CHECK (
  type IN ('flight','train','hotel','ground','dining','excursion',
           'ice_cream','meeting','event','vehicle_hire','parking')
);

-- Satellite for 'parking' parts. Everything is free text, with '' meaning
-- "not stated".
CREATE TABLE parking_details (
    plan_part_id BIGINT PRIMARY KEY REFERENCES plan_parts(id) ON DELETE CASCADE,
    car_park     TEXT NOT NULL DEFAULT '',   -- e.g. "Long Stay 2"
    operator     TEXT NOT NULL DEFAULT '',   -- who runs it or sold the booking
    terminal     TEXT NOT NULL DEFAULT '',   -- the airport terminal it serves
    bay          TEXT NOT NULL DEFAULT '',   -- level, zone or bay
    entry_code   TEXT NOT NULL DEFAULT '',   -- entry code or PIN
    service      TEXT NOT NULL DEFAULT '',   -- "Self-park" | "Meet and greet" | "Valet" | ""
    registration TEXT NOT NULL DEFAULT ''    -- the vehicle registration booked in
);
