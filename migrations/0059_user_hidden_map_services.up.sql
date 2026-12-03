-- Maps apps the user has turned off in a plan's Directions menu, as lowercase
-- keys ("apple", "google", "waze"). Stored as the ones hidden rather than the
-- ones shown, so every app is offered by default and an app added later
-- appears without a backfill. The handler validates the keys.
ALTER TABLE users
  ADD COLUMN hidden_map_services TEXT[] NOT NULL DEFAULT '{}';
