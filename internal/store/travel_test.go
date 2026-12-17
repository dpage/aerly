package store

import "testing"

// TestMyTravelPartsAndTrips covers the store side of travel history: a plan
// passenger's part comes back with its trip id, a trip the viewer created but
// is not travelling on does not, and TravelTrips names the trips asked for.
// The handler test covers the full passenger and visibility matrix.
func TestMyTravelPartsAndTrips(t *testing.T) {
	s := newStore(t)
	if s.pool == nil {
		return
	}
	viewer := mkUser(t, s)
	scan := func(q string, args ...any) int64 {
		t.Helper()
		var id int64
		if err := s.pool.QueryRow(ctx, q, args...).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	trip := scan(`INSERT INTO trips (name, created_by, country_code) VALUES ('Synthetic trip', $1, 'fr') RETURNING id`, viewer)
	onPlan := scan(`INSERT INTO plans (trip_id, type, created_by) VALUES ($1, 'hotel', $2) RETURNING id`, trip, viewer)
	offPlan := scan(`INSERT INTO plans (trip_id, type, created_by) VALUES ($1, 'hotel', $2) RETURNING id`, trip, viewer)
	if err := s.AddPlanPassenger(ctx, onPlan, viewer); err != nil {
		t.Fatal(err)
	}
	part := scan(`INSERT INTO plan_parts (plan_id, starts_at) VALUES ($1, NOW()) RETURNING id`, onPlan)
	scan(`INSERT INTO plan_parts (plan_id, starts_at) VALUES ($1, NOW()) RETURNING id`, offPlan)

	parts, err := s.MyTravelParts(ctx, viewer)
	if err != nil {
		t.Fatal(err)
	}
	if len(parts) != 1 || parts[0].ID != part || parts[0].TripID != trip {
		t.Fatalf("MyTravelParts = %+v, want only part %d on trip %d", parts, part, trip)
	}

	trips, err := s.TravelTrips(ctx, []int64{trip, trip + 1000})
	if err != nil {
		t.Fatal(err)
	}
	if len(trips) != 1 || trips[0] != (TravelTrip{ID: trip, Name: "Synthetic trip", CountryCode: "fr"}) {
		t.Fatalf("TravelTrips = %+v", trips)
	}
}
