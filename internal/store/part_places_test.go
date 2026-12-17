package store

import (
	"testing"
)

// seedPlacesParts inserts a synthetic trip with three parts: one with start
// coordinates only, one with no coordinates, and a dismissed one with
// coordinates. Only the first should ever need places.
func seedPlacesParts(t *testing.T, s *Store) (withCoords, noCoords, dismissed int64) {
	t.Helper()
	user := mkUser(t, s)
	scan := func(q string, args ...any) int64 {
		t.Helper()
		var id int64
		if err := s.pool.QueryRow(ctx, q, args...).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	trip := scan(`INSERT INTO trips (name, created_by) VALUES ('Synthetic trip', $1) RETURNING id`, user)
	plan := scan(`INSERT INTO plans (trip_id, type, created_by) VALUES ($1, 'hotel', $2) RETURNING id`, trip, user)
	withCoords = scan(`INSERT INTO plan_parts (plan_id, starts_at, start_lat, start_lon)
		VALUES ($1, NOW(), 51.5072, -0.1276) RETURNING id`, plan)
	noCoords = scan(`INSERT INTO plan_parts (plan_id, starts_at) VALUES ($1, NOW()) RETURNING id`, plan)
	dismissed = scan(`INSERT INTO plan_parts (plan_id, starts_at, start_lat, start_lon, dismissed_at)
		VALUES ($1, NOW(), 48.8566, 2.3522, NOW()) RETURNING id`, plan)
	return
}

func TestPartsNeedingPlacesAndSetPartPlaces(t *testing.T) {
	s := newStore(t)
	if s.pool == nil {
		return
	}
	withCoords, _, _ := seedPlacesParts(t, s)

	parts, err := s.PartsNeedingPlaces(ctx, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(parts) != 1 || parts[0].ID != withCoords {
		t.Fatalf("PartsNeedingPlaces = %v, want only part %d", parts, withCoords)
	}
	p := parts[0]
	if p.TripID == 0 || p.PlacesResolved {
		t.Fatalf("scanned part = %+v, want a trip id and unresolved", p)
	}

	// Coordinates that no longer match (a concurrent edit) must not write.
	other := 1.0
	ok, err := s.SetPartPlaces(ctx, p.ID, PartPlaces{
		StartCity: "Elsewhere", StartCountry: "xx",
		StartLat: &other, StartLon: p.StartLon,
	})
	if err != nil || ok {
		t.Fatalf("SetPartPlaces with stale coords = %v, %v; want false, nil", ok, err)
	}

	ok, err = s.SetPartPlaces(ctx, p.ID, PartPlaces{
		StartCity: "London", StartCountry: "gb",
		StartLat: p.StartLat, StartLon: p.StartLon, EndLat: p.EndLat, EndLon: p.EndLon,
	})
	if err != nil || !ok {
		t.Fatalf("SetPartPlaces = %v, %v; want true, nil", ok, err)
	}
	got, err := s.PlanPartByID(ctx, p.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.StartCity != "London" || got.StartCountry != "gb" || got.EndCity != "" ||
		got.EndCountry != "" || !got.PlacesResolved {
		t.Fatalf("after SetPartPlaces = %+v", got)
	}

	// Resolved parts leave the queue.
	parts, err = s.PartsNeedingPlaces(ctx, 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(parts) != 0 {
		t.Fatalf("PartsNeedingPlaces after resolve = %d parts, want 0", len(parts))
	}
}

func TestPartsNeedingPlacesLimitAndErrors(t *testing.T) {
	s := newStore(t)
	if s.pool == nil {
		return
	}
	seedPlacesParts(t, s)
	seedPlacesParts(t, s)
	parts, err := s.PartsNeedingPlaces(ctx, 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(parts) != 1 {
		t.Fatalf("limit 1 returned %d parts", len(parts))
	}

	cc := g3CancelledCtx(t)
	if _, err := s.PartsNeedingPlaces(cc, 1); err == nil {
		t.Fatal("PartsNeedingPlaces with a cancelled context: want error")
	}
	if _, err := s.SetPartPlaces(cc, 1, PartPlaces{}); err == nil {
		t.Fatal("SetPartPlaces with a cancelled context: want error")
	}
}
