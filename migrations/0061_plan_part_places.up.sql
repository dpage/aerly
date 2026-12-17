-- City and country for each end of a plan part (issue #129, travel history).
--
-- Reverse geocoded in the background from the part's coordinates, so the
-- travel history page can count cities and countries without asking Geoapify
-- on every page view. Blank means "not known": no coordinates, a rural spot
-- with no city, or not resolved yet. places_resolved distinguishes "resolved,
-- and the answer was blank" from "not looked at yet", so the background sweep
-- does not ask again about a part it has already done.
ALTER TABLE plan_parts
    ADD COLUMN start_city      TEXT    NOT NULL DEFAULT '',
    ADD COLUMN start_country   TEXT    NOT NULL DEFAULT '',
    ADD COLUMN end_city        TEXT    NOT NULL DEFAULT '',
    ADD COLUMN end_country     TEXT    NOT NULL DEFAULT '',
    ADD COLUMN places_resolved BOOLEAN NOT NULL DEFAULT false;

-- Moving either end makes its places stale. Doing this in the database means
-- every writer (user edits, the flight poller filling in airport coordinates,
-- geocoding) invalidates them without each one having to remember to, and the
-- sweep picks the part up again on its next pass.
CREATE FUNCTION plan_parts_reset_places() RETURNS trigger AS $$
BEGIN
    IF NEW.start_lat IS DISTINCT FROM OLD.start_lat
       OR NEW.start_lon IS DISTINCT FROM OLD.start_lon
       OR NEW.end_lat IS DISTINCT FROM OLD.end_lat
       OR NEW.end_lon IS DISTINCT FROM OLD.end_lon THEN
        NEW.start_city := '';
        NEW.start_country := '';
        NEW.end_city := '';
        NEW.end_country := '';
        NEW.places_resolved := false;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER plan_parts_reset_places
    BEFORE UPDATE ON plan_parts
    FOR EACH ROW
    EXECUTE FUNCTION plan_parts_reset_places();

-- The sweep's work queue: small, because almost every part is resolved once
-- the first sweep has run.
CREATE INDEX plan_parts_places_unresolved_idx ON plan_parts (id)
    WHERE NOT places_resolved AND (start_lat IS NOT NULL OR end_lat IS NOT NULL);
