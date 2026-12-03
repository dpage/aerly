-- Ride-hailing services the user wants offered in a plan's Directions menu,
-- as lowercase keys ("uber", "lyft"). Empty by default: links are opt-in,
-- because there is no way to check whether a service operates at a location.
-- The handler validates the keys, so adding a service needs no migration.
ALTER TABLE users
  ADD COLUMN ride_services TEXT[] NOT NULL DEFAULT '{}';
