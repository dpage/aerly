package store

import "context"

// travelMineExpr is the travel history passenger rule: the viewer is on the
// plan itself or on its whole trip. Narrower than calendarMineExpr, which also
// counts every plan on a trip the viewer created: a trip owner who books a
// relative's hotel was not there, and travel history counts where the viewer
// went, not what they organised.
const travelMineExpr = `(
	       EXISTS (SELECT 1 FROM plan_passengers pp
	               WHERE pp.plan_id = pl.id AND pp.user_id = $1)
	    OR EXISTS (SELECT 1 FROM trip_passengers tp
	               WHERE tp.trip_id = pl.trip_id AND tp.user_id = $1)
	)`

// MyTravelParts returns every non-dismissed part of every plan the viewer is a
// passenger on (see travelMineExpr), across all time, ordered by start. The
// plan visibility gate still applies, so a plan hidden from the viewer stays
// hidden even when they are named on it. Cancelled parts are included: the
// client leaves them out of its figures but reports how many there were.
func (s *Store) MyTravelParts(ctx context.Context, viewerID int64) ([]*PlanPart, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT `+planPartColumns+`
		FROM plan_parts part
		JOIN plans pl ON pl.id = part.plan_id
		JOIN trips t ON t.id = pl.trip_id
		WHERE part.dismissed_at IS NULL
		  AND `+travelMineExpr+`
		  AND `+trackerVisible+`
		ORDER BY part.starts_at, part.id`, viewerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*PlanPart
	for rows.Next() {
		p, err := scanPart(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// TravelTrip is the little travel history needs to know about a trip: what to
// call it and which flag to show beside it.
type TravelTrip struct {
	ID          int64
	Name        string
	CountryCode string
}

// TravelTrips returns the named trips, ordered by id. The caller has already
// established the viewer may see a plan on each, so there is no visibility
// gate here; ids that do not exist are simply absent.
func (s *Store) TravelTrips(ctx context.Context, tripIDs []int64) ([]TravelTrip, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT id, name, country_code FROM trips
		WHERE id = ANY($1) ORDER BY id`, tripIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []TravelTrip
	for rows.Next() {
		var t TravelTrip
		if err := rows.Scan(&t.ID, &t.Name, &t.CountryCode); err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}
