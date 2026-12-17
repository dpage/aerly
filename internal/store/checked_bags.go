package store

import "context"

// No checked bags (issue #180): a per-user, per-trip flag saying the user has
// no hold luggage on the trip, so baggage belt alerts are not sent to them.
// A row in trip_no_checked_bags means the flag is set.

// TripNoCheckedBags reports whether userID has set "no checked bags" on tripID.
func (s *Store) TripNoCheckedBags(ctx context.Context, tripID, userID int64) (bool, error) {
	var on bool
	err := s.pool.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM trip_no_checked_bags WHERE trip_id = $1 AND user_id = $2)`,
		tripID, userID).Scan(&on)
	return on, err
}

// SetTripNoCheckedBags sets the flag. Setting it again is a no-op.
func (s *Store) SetTripNoCheckedBags(ctx context.Context, tripID, userID int64) error {
	_, err := s.pool.Exec(ctx, `
		INSERT INTO trip_no_checked_bags (trip_id, user_id) VALUES ($1, $2)
		ON CONFLICT (trip_id, user_id) DO NOTHING`, tripID, userID)
	return err
}

// ClearTripNoCheckedBags clears the flag. No-op when it is not set.
func (s *Store) ClearTripNoCheckedBags(ctx context.Context, tripID, userID int64) error {
	_, err := s.pool.Exec(ctx,
		`DELETE FROM trip_no_checked_bags WHERE trip_id = $1 AND user_id = $2`, tripID, userID)
	return err
}
