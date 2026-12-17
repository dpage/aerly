package store

import "context"

// PartPlaces is the reverse-geocoded city and country of each end of a part,
// together with the coordinates they were resolved from. The coordinates let
// SetPartPlaces refuse to write an answer about a place the part has since
// moved away from.
type PartPlaces struct {
	StartCity    string
	StartCountry string
	EndCity      string
	EndCountry   string
	StartLat     *float64
	StartLon     *float64
	EndLat       *float64
	EndLon       *float64
}

// PartsNeedingPlaces returns up to limit non-dismissed parts that have at
// least one coordinate but whose places have not been resolved for those
// coordinates, oldest id first so a sweep that stops part-way resumes where
// it left off. A part without coordinates never matches: there is nothing to
// look up until something gives it one, which (via the trigger) leaves it
// unresolved and so brings it back here.
func (s *Store) PartsNeedingPlaces(ctx context.Context, limit int) ([]*PlanPart, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT `+planPartColumns+`
		FROM plan_parts part
		JOIN plans pl ON pl.id = part.plan_id
		WHERE NOT part.places_resolved
		  AND (part.start_lat IS NOT NULL OR part.end_lat IS NOT NULL)
		  AND part.dismissed_at IS NULL
		ORDER BY part.id
		LIMIT $1`, limit)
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

// SetPartPlaces records a part's places and marks it resolved, but only while
// its coordinates still equal the ones the places were resolved from. A
// lookup takes a while, and an edit or the flight poller may move the part in
// the meantime; writing then would pin a stale answer to the new coordinates
// with nothing left to correct it. Returns whether the row was updated.
func (s *Store) SetPartPlaces(ctx context.Context, id int64, in PartPlaces) (bool, error) {
	tag, err := s.pool.Exec(ctx, `
		UPDATE plan_parts
		SET start_city = $2, start_country = $3, end_city = $4, end_country = $5,
		    places_resolved = true
		WHERE id = $1
		  AND start_lat IS NOT DISTINCT FROM $6
		  AND start_lon IS NOT DISTINCT FROM $7
		  AND end_lat IS NOT DISTINCT FROM $8
		  AND end_lon IS NOT DISTINCT FROM $9`,
		id, in.StartCity, in.StartCountry, in.EndCity, in.EndCountry,
		in.StartLat, in.StartLon, in.EndLat, in.EndLon)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}
