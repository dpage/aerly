-- Reverse of 0062. There is no older type a parking booking would have been
-- stored as, so existing parking plans become 'excursion', the closest
-- general-purpose type with a single place and a time range, so the narrowed
-- constraint can be applied without deleting user data. The satellite table
-- is dropped first so no orphan detail rows are left behind.

DROP TABLE IF EXISTS parking_details;

UPDATE plans SET type = 'excursion' WHERE type = 'parking';

ALTER TABLE plans DROP CONSTRAINT plans_type_check;
ALTER TABLE plans ADD CONSTRAINT plans_type_check CHECK (
  type IN ('flight','train','hotel','ground','dining','excursion',
           'ice_cream','meeting','event','vehicle_hire')
);
