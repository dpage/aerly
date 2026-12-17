package geocode

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/dpage/aerly/internal/store"
	"github.com/dpage/aerly/internal/testsupport"
)

// fakeCities is a CityReverser answering from a table keyed by "lat,lon". It
// counts calls, can fail, and can run a hook before answering so a test can
// move the part while the lookup is "in flight".
type fakeCities struct {
	stubGeo
	places map[string][2]string
	err    error
	calls  int
	during func()
}

func (f *fakeCities) ReverseCity(_ context.Context, lat, lon float64) (string, string, bool, error) {
	f.calls++
	if f.during != nil {
		f.during()
	}
	if f.err != nil {
		return "", "", false, f.err
	}
	a, ok := f.places[fmt.Sprintf("%g,%g", lat, lon)]
	return a[0], a[1], ok, nil
}

// placesPart inserts a hotel or flight part with the given coordinates on a
// fresh synthetic trip and returns it as the store reads it.
func placesPart(t *testing.T, st *store.Store, typ string, startLat, startLon, endLat, endLon *float64) *store.PlanPart {
	t.Helper()
	ctx := context.Background()
	owner := testsupport.InsertUser(t, st.Pool(), fmt.Sprintf("places-%d", time.Now().UnixNano()), false, true)
	trip := mkTripDB(t, st.Pool(), owner)
	var planID, partID int64
	if err := st.Pool().QueryRow(ctx,
		`INSERT INTO plans (trip_id, type, created_by) VALUES ($1, $2, $3) RETURNING id`, trip, typ, owner,
	).Scan(&planID); err != nil {
		t.Fatal(err)
	}
	if err := st.Pool().QueryRow(ctx, `
		INSERT INTO plan_parts (plan_id, starts_at, start_lat, start_lon, end_lat, end_lon)
		VALUES ($1, NOW(), $2, $3, $4, $5) RETURNING id`, planID, startLat, startLon, endLat, endLon,
	).Scan(&partID); err != nil {
		t.Fatal(err)
	}
	p, err := st.PlanPartByID(ctx, partID)
	if err != nil {
		t.Fatal(err)
	}
	return p
}

func f64(v float64) *float64 { return &v }

func placesStore(t *testing.T) *store.Store {
	t.Helper()
	pool := testsupport.NewPool(t)
	if pool == nil {
		return nil
	}
	return store.New(pool)
}

func TestResolvePartPlacesBothEnds(t *testing.T) {
	st := placesStore(t)
	if st == nil {
		return
	}
	ctx := context.Background()
	p := placesPart(t, st, "flight", f64(51.47), f64(-0.4543), f64(49.0097), f64(2.5479))
	cr := &fakeCities{places: map[string][2]string{
		"51.47,-0.4543":  {"London", "gb"},
		"49.0097,2.5479": {"Roissy-en-France", "fr"},
	}}
	ok, err := ResolvePartPlaces(ctx, st, cr, p)
	if err != nil || !ok {
		t.Fatalf("ResolvePartPlaces = %v, %v", ok, err)
	}
	got, _ := st.PlanPartByID(ctx, p.ID)
	if got.StartCity != "London" || got.StartCountry != "gb" ||
		got.EndCity != "Roissy-en-France" || got.EndCountry != "fr" || !got.PlacesResolved {
		t.Fatalf("places = %+v", got)
	}
	if cr.calls != 2 {
		t.Fatalf("made %d lookups, want 2", cr.calls)
	}
}

func TestResolvePartPlacesReusesIdenticalEnds(t *testing.T) {
	st := placesStore(t)
	if st == nil {
		return
	}
	ctx := context.Background()
	p := placesPart(t, st, "hotel", f64(51.5072), f64(-0.1276), f64(51.5072), f64(-0.1276))
	cr := &fakeCities{places: map[string][2]string{"51.5072,-0.1276": {"London", "gb"}}}
	if ok, err := ResolvePartPlaces(ctx, st, cr, p); err != nil || !ok {
		t.Fatalf("ResolvePartPlaces = %v, %v", ok, err)
	}
	if cr.calls != 1 {
		t.Fatalf("made %d lookups, want 1", cr.calls)
	}
	got, _ := st.PlanPartByID(ctx, p.ID)
	if got.EndCity != "London" || got.EndCountry != "gb" {
		t.Fatalf("end places = %q %q", got.EndCity, got.EndCountry)
	}
}

func TestResolvePartPlacesEndOnlyAndMiss(t *testing.T) {
	st := placesStore(t)
	if st == nil {
		return
	}
	ctx := context.Background()
	// No start coordinates, and an end out at sea: resolved, but blank.
	p := placesPart(t, st, "hotel", nil, nil, f64(0), f64(0))
	cr := &fakeCities{}
	if ok, err := ResolvePartPlaces(ctx, st, cr, p); err != nil || !ok {
		t.Fatalf("ResolvePartPlaces = %v, %v", ok, err)
	}
	got, _ := st.PlanPartByID(ctx, p.ID)
	if got.StartCity != "" || got.EndCountry != "" || !got.PlacesResolved {
		t.Fatalf("places = %+v, want blank but resolved", got)
	}
}

func TestResolvePartPlacesSkipsImpossibleCoordinates(t *testing.T) {
	st := placesStore(t)
	if st == nil {
		return
	}
	ctx := context.Background()
	p := placesPart(t, st, "flight", f64(123), f64(0), f64(0), f64(200))
	cr := &fakeCities{err: errors.New("geoapify: status 400")}
	if ok, err := ResolvePartPlaces(ctx, st, cr, p); err != nil || !ok {
		t.Fatalf("ResolvePartPlaces = %v, %v", ok, err)
	}
	if cr.calls != 0 {
		t.Fatalf("made %d lookups, want none", cr.calls)
	}
	if got, _ := st.PlanPartByID(ctx, p.ID); !got.PlacesResolved {
		t.Fatal("part not marked resolved")
	}
}

func TestResolvePartPlacesErrorLeavesUnresolved(t *testing.T) {
	st := placesStore(t)
	if st == nil {
		return
	}
	ctx := context.Background()
	for name, p := range map[string]*store.PlanPart{
		"start": placesPart(t, st, "hotel", f64(51.5), f64(-0.1), nil, nil),
		"end":   placesPart(t, st, "hotel", nil, nil, f64(51.5), f64(-0.1)),
	} {
		t.Run(name, func(t *testing.T) {
			cr := &fakeCities{err: errors.New("geoapify: status 429")}
			if ok, err := ResolvePartPlaces(ctx, st, cr, p); err == nil || ok {
				t.Fatalf("ResolvePartPlaces = %v, %v; want an error", ok, err)
			}
			got, _ := st.PlanPartByID(ctx, p.ID)
			if got.PlacesResolved {
				t.Fatal("a failed lookup marked the part resolved")
			}
		})
	}
}

func TestResolvePartPlacesConcurrentMoveNotOverwritten(t *testing.T) {
	st := placesStore(t)
	if st == nil {
		return
	}
	ctx := context.Background()
	p := placesPart(t, st, "hotel", f64(51.5072), f64(-0.1276), nil, nil)
	cr := &fakeCities{
		places: map[string][2]string{"51.5072,-0.1276": {"London", "gb"}},
		during: func() {
			if _, err := st.Pool().Exec(ctx,
				`UPDATE plan_parts SET start_lat = 48.8566, start_lon = 2.3522 WHERE id = $1`, p.ID); err != nil {
				t.Fatal(err)
			}
		},
	}
	ok, err := ResolvePartPlaces(ctx, st, cr, p)
	if err != nil || ok {
		t.Fatalf("ResolvePartPlaces = %v, %v; want false, nil", ok, err)
	}
	got, _ := st.PlanPartByID(ctx, p.ID)
	if got.StartCity != "" || got.PlacesResolved {
		t.Fatalf("stale places written onto moved part: %+v", got)
	}
}

// TestPlanPartsResolvesPlaces checks the hook at the end of PlanParts: a plan
// whose geocoder can reverse cities gets its places straight away, a dismissed
// part is skipped, and a failure is left for the sweep rather than returned.
func TestPlanPartsResolvesPlaces(t *testing.T) {
	st := placesStore(t)
	if st == nil {
		return
	}
	ctx := context.Background()
	p := placesPart(t, st, "hotel", f64(51.5072), f64(-0.1276), nil, nil)
	var dismissed int64
	if err := st.Pool().QueryRow(ctx, `
		INSERT INTO plan_parts (plan_id, starts_at, start_lat, start_lon, dismissed_at)
		VALUES ($1, NOW(), 48.8566, 2.3522, NOW()) RETURNING id`, p.PlanID,
	).Scan(&dismissed); err != nil {
		t.Fatal(err)
	}
	if _, err := st.Pool().Exec(ctx,
		`INSERT INTO plan_parts (plan_id, starts_at) VALUES ($1, NOW())`, p.PlanID); err != nil {
		t.Fatal(err)
	}

	failing := &fakeCities{err: errors.New("boom")}
	if _, err := PlanParts(ctx, st, testResolver(failing, nil), p.PlanID); err != nil {
		t.Fatalf("PlanParts with a failing reverser: %v", err)
	}
	if got, _ := st.PlanPartByID(ctx, p.ID); got.PlacesResolved {
		t.Fatal("a failed lookup marked the part resolved")
	}

	cr := &fakeCities{places: map[string][2]string{"51.5072,-0.1276": {"London", "gb"}}}
	if _, err := PlanParts(ctx, st, testResolver(cr, nil), p.PlanID); err != nil {
		t.Fatal(err)
	}
	if got, _ := st.PlanPartByID(ctx, p.ID); got.StartCity != "London" || !got.PlacesResolved {
		t.Fatalf("places = %+v", got)
	}
	if got, _ := st.PlanPartByID(ctx, dismissed); got.PlacesResolved {
		t.Fatal("a dismissed part was resolved")
	}
	if cr.calls != 1 {
		t.Fatalf("made %d lookups, want 1", cr.calls)
	}

	// A resolver told to skip places leaves them to the sweep.
	other := placesPart(t, st, "hotel", f64(51.5072), f64(-0.1276), nil, nil)
	skip := testResolver(cr, nil)
	skip.SkipPlaces = true
	if _, err := PlanParts(ctx, st, skip, other.PlanID); err != nil {
		t.Fatal(err)
	}
	if got, _ := st.PlanPartByID(ctx, other.ID); got.PlacesResolved {
		t.Fatal("SkipPlaces still resolved the part")
	}

	// A store that cannot read the parts back is logged, not returned.
	resolvePlanPlaces(cancelledCtx(), st, cr, p.PlanID)
}

func cancelledCtx() context.Context {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	return ctx
}
