-- Per-traveller "no checked bags on this trip" flag (issue #180). A row means
-- the user has no hold luggage on any flight in the trip, so the poller skips
-- their baggage belt alerts; every other flight alert still reaches them.
-- Per user rather than per trip because people sharing a trip pack
-- differently.
CREATE TABLE trip_no_checked_bags (
    trip_id BIGINT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (trip_id, user_id)
);
