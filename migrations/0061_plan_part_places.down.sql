DROP INDEX IF EXISTS plan_parts_places_unresolved_idx;
DROP TRIGGER IF EXISTS plan_parts_reset_places ON plan_parts;
DROP FUNCTION IF EXISTS plan_parts_reset_places();
ALTER TABLE plan_parts
    DROP COLUMN places_resolved,
    DROP COLUMN end_country,
    DROP COLUMN end_city,
    DROP COLUMN start_country,
    DROP COLUMN start_city;
