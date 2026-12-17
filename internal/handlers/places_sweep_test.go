package handlers

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/dpage/aerly/internal/store"
	"golang.org/x/time/rate"
)

// cityGeocoder is a fakeGeocoder that can also reverse cities, answering from
// a table keyed by "lat,lon", counting lookups and optionally failing.
type cityGeocoder struct {
	fakeGeocoder
	cities map[string][2]string
	err    error
	failAt string // fail only for this "lat,lon"
	calls  *int
}

func (c cityGeocoder) ReverseCity(_ context.Context, lat, lon float64) (string, string, bool, error) {
	*c.calls++
	key := fmt.Sprintf("%g,%g", lat, lon)
	if c.err != nil {
		return "", "", false, c.err
	}
	if key == c.failAt {
		return "", "", false, errors.New("geoapify: status 400")
	}
	a, ok := c.cities[key]
	return a[0], a[1], ok, nil
}

// sweepPart inserts a hotel part at the given start coordinate on a fresh
// synthetic trip and returns its id.
func sweepPart(t *testing.T, e *testEnv, lat, lon float64) int64 {
	t.Helper()
	ctx := context.Background()
	uid := e.user(t, fmt.Sprintf("sweeper%d", time.Now().UnixNano()), false)
	trip, err := e.store.CreateTrip(ctx, store.CreateTripPayload{Name: "Synthetic trip"}, uid)
	if err != nil {
		t.Fatal(err)
	}
	var planID, partID int64
	if err := e.pool.QueryRow(ctx,
		`INSERT INTO plans (trip_id, type, created_by) VALUES ($1, 'hotel', $2) RETURNING id`, trip.ID, uid,
	).Scan(&planID); err != nil {
		t.Fatal(err)
	}
	if err := e.pool.QueryRow(ctx, `
		INSERT INTO plan_parts (plan_id, starts_at, start_lat, start_lon)
		VALUES ($1, NOW(), $2, $3) RETURNING id`, planID, lat, lon,
	).Scan(&partID); err != nil {
		t.Fatal(err)
	}
	return partID
}

func sweepEnv(t *testing.T, cg cityGeocoder) *testEnv {
	t.Helper()
	e := setup(t, nil, nil)
	e.api.Geocoder = cg
	e.api.placesLimiter = rate.NewLimiter(rate.Inf, 1)
	return e
}

func TestSweepPartPlacesResolvesAll(t *testing.T) {
	calls := 0
	e := sweepEnv(t, cityGeocoder{
		cities: map[string][2]string{"51.5072,-0.1276": {"London", "gb"}},
		calls:  &calls,
	})
	ctx := context.Background()
	london1 := sweepPart(t, e, 51.5072, -0.1276)
	london2 := sweepPart(t, e, 51.5072, -0.1276)
	sea := sweepPart(t, e, 0, 0)

	e.api.SweepPartPlaces(ctx)

	for id, want := range map[int64]string{london1: "London", london2: "London", sea: ""} {
		p, err := e.store.PlanPartByID(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		if !p.PlacesResolved || p.StartCity != want {
			t.Errorf("part %d: resolved=%v city=%q, want true %q", id, p.PlacesResolved, p.StartCity, want)
		}
	}
	if left, _ := e.store.PartsNeedingPlaces(ctx, 10); len(left) != 0 {
		t.Fatalf("%d parts still unresolved", len(left))
	}
}

func TestSweepPartPlacesStopsOnRepeatedErrors(t *testing.T) {
	calls := 0
	e := sweepEnv(t, cityGeocoder{err: errors.New("geoapify: status 429"), calls: &calls})
	ctx := context.Background()
	for i := 0; i < placesSweepMaxFailures+2; i++ {
		sweepPart(t, e, 51.5+float64(i), -0.1276)
	}

	e.api.SweepPartPlaces(ctx)

	if calls != placesSweepMaxFailures {
		t.Fatalf("made %d lookups, want %d before giving up", calls, placesSweepMaxFailures)
	}
	if left, _ := e.store.PartsNeedingPlaces(ctx, 10); len(left) != placesSweepMaxFailures+2 {
		t.Fatalf("%d parts unresolved, want all", len(left))
	}
}

// TestSweepPartPlacesSkipsFailingPart checks one part whose lookup always
// fails does not hold up the parts behind it.
func TestSweepPartPlacesSkipsFailingPart(t *testing.T) {
	calls := 0
	e := sweepEnv(t, cityGeocoder{
		cities: map[string][2]string{"48.8566,2.3522": {"Paris", "fr"}},
		failAt: "51.5072,-0.1276",
		calls:  &calls,
	})
	ctx := context.Background()
	bad := sweepPart(t, e, 51.5072, -0.1276)
	good := sweepPart(t, e, 48.8566, 2.3522)

	e.api.SweepPartPlaces(ctx)

	left, _ := e.store.PartsNeedingPlaces(ctx, 10)
	if len(left) != 1 || left[0].ID != bad {
		t.Fatalf("unresolved parts %v, want only the failing one", left)
	}
	if p, _ := e.store.PlanPartByID(ctx, good); p.StartCity != "Paris" {
		t.Fatalf("good part city %q, want Paris", p.StartCity)
	}
}

// TestSweepPartPlacesPacesNewCoordinatesOnly checks the sweep waits on its
// limiter for each new coordinate but not for one it has already asked about,
// and that a failed wait counts as a lookup error.
func TestSweepPartPlacesPacesNewCoordinatesOnly(t *testing.T) {
	calls := 0
	e := sweepEnv(t, cityGeocoder{
		cities: map[string][2]string{"51.5072,-0.1276": {"London", "gb"}},
		calls:  &calls,
	})
	sweepPart(t, e, 51.5072, -0.1276)
	sweepPart(t, e, 51.5072, -0.1276)
	sweepPart(t, e, 48.8566, 2.3522)

	// A limiter with exactly one token and no refill: the first coordinate
	// takes it, the repeat needs none, and the third coordinate's wait fails
	// at once, because no token can arrive before the context's deadline.
	e.api.placesLimiter = rate.NewLimiter(0, 1)
	ctx, cancel := context.WithTimeout(context.Background(), time.Hour)
	defer cancel()
	e.api.SweepPartPlaces(ctx)

	if calls != 2 {
		t.Fatalf("made %d lookups, want 2 (one fresh, one repeat)", calls)
	}
	if left, _ := e.store.PartsNeedingPlaces(context.Background(), 10); len(left) != 1 {
		t.Fatalf("%d parts unresolved, want 1", len(left))
	}
}

func TestSweepPartPlacesQueryError(t *testing.T) {
	calls := 0
	e := sweepEnv(t, cityGeocoder{calls: &calls})
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	e.api.SweepPartPlaces(ctx) // logs and returns
	if calls != 0 {
		t.Fatalf("made %d lookups, want 0", calls)
	}
}

// TestSweepPartPlacesMovedPartIsNotRetriedInSweep checks a part whose
// coordinates keep changing under the sweep is tried once per sweep rather
// than read back for ever.
func TestSweepPartPlacesMovedPartIsNotRetriedInSweep(t *testing.T) {
	calls := 0
	e := sweepEnv(t, cityGeocoder{calls: &calls})
	id := sweepPart(t, e, 51.5072, -0.1276)
	cg := e.api.Geocoder.(cityGeocoder)
	e.api.Geocoder = movingGeocoder{cityGeocoder: cg, e: e, id: id}

	e.api.SweepPartPlaces(context.Background())

	if calls != 1 {
		t.Fatalf("made %d lookups, want 1", calls)
	}
	if p, _ := e.store.PlanPartByID(context.Background(), id); p.PlacesResolved {
		t.Fatal("moved part marked resolved")
	}
}

// movingGeocoder nudges the part's coordinates during each lookup, as an edit
// racing the sweep would.
type movingGeocoder struct {
	cityGeocoder
	e  *testEnv
	id int64
}

func (m movingGeocoder) ReverseCity(ctx context.Context, lat, lon float64) (string, string, bool, error) {
	if _, err := m.e.pool.Exec(ctx,
		`UPDATE plan_parts SET start_lat = start_lat + 0.001 WHERE id = $1`, m.id); err != nil {
		return "", "", false, err
	}
	return m.cityGeocoder.ReverseCity(ctx, lat, lon)
}

func TestRunPartPlacesSweeperNoReverser(t *testing.T) {
	e := setup(t, nil, nil)
	// No geocoder, and one that cannot reverse cities: both return at once
	// even with a context that is never cancelled.
	e.api.RunPartPlacesSweeper(context.Background(), time.Hour)
	e.api.Geocoder = fakeGeocoder{}
	e.api.RunPartPlacesSweeper(context.Background(), time.Hour)
	e.api.SweepPartPlaces(context.Background())
}

func TestRunPartPlacesSweeperTicksUntilCancelled(t *testing.T) {
	calls := 0
	e := sweepEnv(t, cityGeocoder{
		cities: map[string][2]string{
			"51.5072,-0.1276": {"London", "gb"},
			"48.8566,2.3522":  {"Paris", "fr"},
		},
		calls: &calls,
	})
	first := sweepPart(t, e, 51.5072, -0.1276)

	ctx, cancel := context.WithCancel(context.Background())
	tick := make(chan time.Time)
	done := make(chan struct{})
	go func() {
		e.api.runPartPlacesSweeper(ctx, tick)
		close(done)
	}()

	// The unbuffered send is received only once the opening sweep is over.
	tick <- time.Now()
	if p, _ := e.store.PlanPartByID(context.Background(), first); p.StartCity != "London" {
		t.Fatalf("opening sweep: city = %q", p.StartCity)
	}
	// A part added later is picked up by a later tick; the sweep for this
	// tick has finished by the time the next send is received.
	second := sweepPart(t, e, 48.8566, 2.3522)
	tick <- time.Now()
	tick <- time.Now()
	cancel()
	<-done
	if p, _ := e.store.PlanPartByID(context.Background(), second); p.StartCity != "Paris" {
		t.Fatalf("ticked sweep: city = %q", p.StartCity)
	}

	// The public wrapper builds its own ticker and still stops on cancel.
	e.api.RunPartPlacesSweeper(ctx, time.Hour)
}
