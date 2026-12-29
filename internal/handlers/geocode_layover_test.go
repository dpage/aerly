package handlers

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/dpage/aerly/internal/geocode"
	"github.com/dpage/aerly/internal/store"
)

// Synthetic points for the layover tests, named for the country each one
// reverse-geocodes to in layoverGeocoder.
var (
	ptHome    = [2]float64{51.1, -0.1} // gb, the home airport
	ptUKCity  = [2]float64{55.9, -3.2} // gb, a destination in the home country
	ptLayover = [2]float64{50.0, 8.5}  // de
	ptAbroad  = [2]float64{53.4, -6.2} // ie
	ptUSHome  = [2]float64{40.6, -73.7}
	ptAtSea   = [2]float64{50.0, -30.0} // no country
	// ptAbroadCity is a second point in the same country as ptAbroad.
	ptAbroadCity = [2]float64{53.3, -6.3}
)

var layoverGeocoder = fakeGeocoder{
	byCoord: map[[2]float64]string{
		ptHome: "gb", ptUKCity: "gb", ptLayover: "de", ptAbroad: "ie", ptUSHome: "us",
		ptAbroadCity: "ie",
	},
	placeByCoord: map[[2]float64]string{
		ptHome: "Hometown, United Kingdom", ptUKCity: "Testburgh, United Kingdom",
		ptLayover: "Teststadt, Germany", ptAbroad: "Testford, Ireland",
		ptAbroadCity: "Testford, Ireland",
	},
	countryByQuery: map[string]string{
		"Testburgh, UK": "gb", "Testford, Ireland": "ie", "Testville, France": "fr",
		"Testville France": "fr", "Testham": "fr", "Testham, USA": "us",
	},
	formatted: map[string]string{
		"Testville, France": "Testville, France", "Testville France": "Testville, France",
		"Testham":      "Testham, France",
		"Testham, USA": "Testham, NY, United States of America",
	},
}

// layoverPart is one plan part: its type, start and length in hours from the
// start of the trip, and its plotted points (none, one or two).
type layoverPart struct {
	kind       string
	at, length float64
	points     [][2]float64
}

func leg(at, length float64, from, to [2]float64) layoverPart {
	return layoverPart{"flight", at, length, [][2]float64{from, to}}
}

func stay(at, length float64, points ...[2]float64) layoverPart {
	return layoverPart{"hotel", at, length, points}
}

// layoverTrip stores a trip with the given destination and parts.
func layoverTrip(t *testing.T, e *testEnv, uid int64, destination string, parts []layoverPart) *store.Trip {
	t.Helper()
	ctx := context.Background()
	trip, err := e.store.CreateTrip(ctx, store.CreateTripPayload{
		Name: "Test layover trip", Destination: destination,
	}, uid)
	if err != nil {
		t.Fatal(err)
	}
	hours := func(h float64) time.Duration { return time.Duration(h * float64(time.Hour)) }
	base := time.Date(2026, 3, 2, 8, 0, 0, 0, time.UTC)
	for _, p := range parts {
		start := base.Add(hours(p.at))
		in := store.CreatePlanPartPayload{
			StartsAt: start, StartLabel: "Test start", EndLabel: "Test end",
			StartTZSource: "floating", EndTZSource: "floating",
		}
		if p.length > 0 {
			end := start.Add(hours(p.length))
			in.EndsAt = &end
		}
		if len(p.points) > 0 {
			in.StartLat, in.StartLon = &p.points[0][0], &p.points[0][1]
		}
		if len(p.points) > 1 {
			in.EndLat, in.EndLon = &p.points[1][0], &p.points[1][1]
		}
		if p.kind == "hotel" {
			in.Hotel = &store.HotelDetail{PropertyName: "Test Hotel"}
		}
		if _, err := e.store.CreatePlan(ctx, store.CreatePlanPayload{
			TripID: trip.ID, Type: p.kind, Title: "Test plan",
			Parts: []store.CreatePlanPartPayload{in},
		}, uid); err != nil {
			t.Fatal(err)
		}
	}
	return trip
}

// TestDeriveTripCountryLayover covers issue #202: a country the trip only
// changes planes in must not take the flag from the place it is going to, and
// a trip that really goes abroad must keep the away country.
func TestDeriveTripCountryLayover(t *testing.T) {
	// Home to a city in the home country and back, changing planes in Germany
	// each way. The three-day hotel is not plotted.
	viaLayover := []layoverPart{
		leg(0, 2, ptHome, ptLayover), leg(3, 2, ptLayover, ptUKCity),
		stay(6, 66),
		leg(75, 2, ptUKCity, ptLayover), leg(78, 2, ptLayover, ptHome),
	}
	// departs is a flight with only its departure plotted.
	departs := func(at, length float64, from [2]float64) layoverPart {
		return layoverPart{"flight", at, length, [][2]float64{from}}
	}
	cases := []struct {
		name, destination string
		parts             []layoverPart
		want              string
		wantDestination   string // when it differs from destination
	}{
		{"layover on the way to a stated home-country destination", "Testburgh, UK", viaLayover, "gb", ""},
		{"the same with no destination stated", "", viaLayover, "gb", "Testburgh, United Kingdom"},
		{"the same with the hotel plotted", "Testburgh, UK",
			append([]layoverPart{stay(6, 66, ptUKCity)}, viaLayover...), "gb", ""},
		{"one stray foreign point on a home-country trip", "Testburgh, UK",
			[]layoverPart{leg(0, 2, ptHome, ptUKCity), stay(3, 66, ptUKCity), stay(10, 2, ptLayover)}, "gb", ""},
		{"no return booked", "Testburgh, UK",
			[]layoverPart{leg(0, 2, ptHome, ptLayover), leg(3, 2, ptLayover, ptUKCity)}, "gb", ""},
		{"destination not plotted at all", "Testville, France",
			[]layoverPart{leg(0, 2, ptHome, ptLayover)}, "fr", ""},
		{"the same, naming the country without a comma", "Testville France",
			[]layoverPart{leg(0, 2, ptHome, ptLayover)}, "fr", ""},
		{"the same, naming the country by a short form", "Testham, USA",
			[]layoverPart{leg(0, 2, ptHome, ptLayover)}, "us", ""},
		{"day trip to a place whose name matches one in another country", "Testham",
			[]layoverPart{leg(0, 1, ptHome, ptAbroad), leg(9, 1, ptAbroad, ptHome)}, "ie", ""},
		{"one way to a place whose name matches one in another country", "Testham",
			[]layoverPart{leg(0, 1, ptHome, ptAbroad)}, "ie", ""},
		{"layover outweighing both ends", "",
			[]layoverPart{
				leg(0, 8, ptUSHome, ptLayover), leg(10, 2, ptLayover, ptUKCity),
				leg(84, 2, ptUKCity, ptLayover), leg(88, 8, ptLayover, ptUSHome),
			}, "gb", "Testburgh, United Kingdom"},
		{"abroad, with local travel during the stay", "",
			[]layoverPart{
				// No gap between journeys reaches a day; the visit as a whole does.
				leg(0, 1, ptHome, ptAbroad), leg(12, 1, ptAbroad, ptAbroadCity),
				leg(30, 0, ptAbroadCity, ptAbroad), leg(45, 1, ptAbroad, ptHome),
			}, "ie", "Testford, Ireland"},
		{"abroad after a longer stay at home", "",
			[]layoverPart{
				stay(0, 96, ptHome), leg(97, 1, ptHome, ptAbroad), leg(170, 1, ptAbroad, ptHome),
			}, "ie", "Testford, Ireland"},
		{"home territory passed through between two visits abroad", "",
			[]layoverPart{
				leg(0, 1, ptHome, ptAbroad), leg(49, 1, ptAbroad, ptHome),
				leg(150, 1, ptHome, ptAbroad), leg(200, 1, ptAbroad, ptHome),
			}, "ie", "Testford, Ireland"},
		{"a day abroad only once local travel is counted", "Testville, France",
			[]layoverPart{leg(0, 1, ptHome, ptAbroad), leg(24, 2, ptAbroad, ptAbroadCity)}, "ie", ""},
		{"a day's stopover, keeping the stated destination", "Testburgh, UK",
			[]layoverPart{
				leg(0, 2, ptHome, ptLayover), leg(32, 2, ptLayover, ptUKCity), leg(90, 1, ptUKCity, ptHome),
			}, "de", ""},
		{"a day's stopover, then a home hotel and no journey after it", "Testburgh, UK",
			[]layoverPart{leg(0, 2, ptHome, ptLayover), leg(32, 2, ptLayover, ptUKCity), stay(48, 24, ptUKCity)}, "de", ""},
		{"a day's stopover, then an unplotted home hotel", "Testburgh, UK",
			[]layoverPart{leg(0, 2, ptHome, ptLayover), leg(32, 2, ptLayover, ptUKCity), stay(48, 24)}, "de", ""},
		{"a day's stopover with no way home recorded", "Testburgh, UK",
			[]layoverPart{leg(0, 2, ptHome, ptLayover), stay(3, 30, ptLayover)}, "de", ""},
		{"layover, then a home hotel and no journey after it", "",
			[]layoverPart{leg(0, 2, ptHome, ptLayover), leg(3, 2, ptLayover, ptUKCity), stay(6, 66, ptUKCity)},
			"gb", "Testburgh, United Kingdom"},
		{"a day abroad before a departure with only its start plotted", "Testburgh, UK",
			[]layoverPart{leg(0, 2, ptHome, ptLayover), departs(32, 2, ptLayover)}, "de", ""},
		{"abroad, with a taxi to an address that isn't plotted", "Testburgh, UK",
			[]layoverPart{
				leg(0, 1, ptHome, ptAbroad), {"ground", 2, 1, [][2]float64{ptAbroad}}, leg(60, 1, ptAbroad, ptHome),
			}, "ie", ""},
		{"local travel overlapping a departure within the day", "Testburgh, UK",
			[]layoverPart{
				leg(0, 1, ptHome, ptAbroad), leg(23, 2, ptAbroad, ptAbroadCity), leg(24, 1, ptAbroad, ptHome),
			}, "gb", ""},
		{"a hotel abroad outlasting a departure from elsewhere", "Testburgh, UK",
			[]layoverPart{
				leg(0, 1, ptHome, ptAbroad), stay(2, 20, ptAbroad), leg(12, 1, ptLayover, ptHome),
			}, "gb", ""},
		{"two visits outweighing one longer one", "",
			[]layoverPart{
				leg(0, 1, ptHome, ptAbroad), leg(31, 1, ptAbroad, ptLayover),
				leg(82, 1, ptLayover, ptAbroad), leg(113, 1, ptAbroad, ptHome),
			}, "ie", "Testford, Ireland"},
		{"a day-long journey with only its layover end plotted", "Testburgh, UK",
			[]layoverPart{leg(0, 2, ptHome, ptLayover), {"train", 3, 30, [][2]float64{ptLayover}}}, "gb", ""},
		{"day trip abroad", "",
			[]layoverPart{leg(0, 1, ptHome, ptAbroad), leg(9, 1, ptAbroad, ptHome)}, "ie", "Testford, Ireland"},
		{"one way abroad", "Testford, Ireland",
			[]layoverPart{leg(0, 1, ptHome, ptAbroad)}, "ie", ""},
		{"abroad when a leg's arrival has no country", "",
			[]layoverPart{leg(0, 1, ptHome, ptAbroad), leg(30, 5, ptAbroad, ptAtSea), leg(80, 5, ptAtSea, ptHome)},
			"ie", "Testford, Ireland"},
	}
	e := setup(t, nil, nil)
	e.api.Geocoder = layoverGeocoder
	ctx := context.Background()
	uid := e.user(t, "testuser", false)
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			trip := layoverTrip(t, e, uid, tc.destination, tc.parts)
			e.api.BackfillTripCountries(ctx)
			e.api.BackfillTripDestinations(ctx)
			// A flag frozen before the fix is put right by the startup pass,
			// which must also leave a stated destination alone.
			check := func(when string) {
				t.Helper()
				got, err := e.store.TripByID(ctx, trip.ID)
				if err != nil {
					t.Fatal(err)
				}
				if got.CountryCode != tc.want {
					t.Errorf("%s: country = %q, want %q", when, got.CountryCode, tc.want)
				}
				want := tc.destination
				if tc.wantDestination != "" {
					want = tc.wantDestination
				}
				if got.Destination != want {
					t.Errorf("%s: destination = %q, want %q", when, got.Destination, want)
				}
			}
			check("derived")
			if err := e.store.SetTripCountry(ctx, trip.ID, "xx"); err != nil {
				t.Fatal(err)
			}
			e.api.ReconcileTripPlaces(ctx)
			check("reconciled")
		})
	}
}

// flakyCountryGeocoder fails the stated destination's lookup whilst down.
type flakyCountryGeocoder struct {
	fakeGeocoder
	down *bool
}

func (f flakyCountryGeocoder) GeocodeCountry(ctx context.Context, q string) (string, bool, error) {
	if *f.down {
		return "", false, errors.New("lookup failed")
	}
	return f.fakeGeocoder.GeocodeCountry(ctx, q)
}

// TestTripCountryDestinationLookupFails checks a failed lookup of the stated
// destination stores nothing, neither the layover's flag nor the "no country"
// marker, and that every path puts the flag right once lookups work again.
func TestTripCountryDestinationLookupFails(t *testing.T) {
	e := setup(t, nil, nil)
	down := true
	e.api.Geocoder = flakyCountryGeocoder{layoverGeocoder, &down}
	ctx := context.Background()
	uid := e.user(t, "testuser", false)
	const dest = "Testburgh, UK"
	trip := layoverTrip(t, e, uid, dest, []layoverPart{
		leg(0, 2, ptHome, ptLayover), leg(3, 2, ptLayover, ptUKCity),
	})
	passes := map[string]func(){
		"country backfill": func() { e.api.BackfillTripCountries(ctx) },
		"import":           func() { e.api.deriveAndStoreTripPlace(ctx, trip) },
		"reconcile":        func() { e.api.ReconcileTripPlaces(ctx) },
	}
	for _, tc := range []struct {
		down bool
		want string
	}{{true, ""}, {false, "gb"}} {
		down = tc.down
		for name, run := range passes {
			if err := e.store.SetTripCountry(ctx, trip.ID, ""); err != nil {
				t.Fatal(err)
			}
			trip.CountryCode = ""
			run()
			got, err := e.store.TripByID(ctx, trip.ID)
			if err != nil {
				t.Fatal(err)
			}
			if got.CountryCode != tc.want || got.Destination != dest {
				t.Errorf("%s, lookups down=%v: country = %q, destination = %q; want %q, %q",
					name, tc.down, got.CountryCode, got.Destination, tc.want, dest)
			}
		}
	}
}

// flakyCandidatesGeocoder fails the lookup that checks which country a
// destination names, whilst down, though its country is already known.
type flakyCandidatesGeocoder struct {
	fakeGeocoder
	down *bool
}

func (f flakyCandidatesGeocoder) Candidates(ctx context.Context, q geocode.Query) ([]geocode.Candidate, error) {
	if *f.down {
		return nil, errors.New("lookup failed")
	}
	return f.fakeGeocoder.Candidates(ctx, q)
}

// TestTripCountryNameCheckFails checks that when a destination's country can't
// be checked, the unchecked country is not stored, and the flag is put right
// once lookups work again.
func TestTripCountryNameCheckFails(t *testing.T) {
	e := setup(t, nil, nil)
	down := true
	e.api.Geocoder = flakyCandidatesGeocoder{layoverGeocoder, &down}
	ctx := context.Background()
	trip := layoverTrip(t, e, e.user(t, "testuser", false), "Testham",
		[]layoverPart{leg(0, 1, ptHome, ptAbroad)})
	for _, tc := range []struct {
		down bool
		want string
	}{{true, ""}, {false, "ie"}} {
		down = tc.down
		e.api.BackfillTripCountries(ctx)
		e.api.deriveAndStoreTripPlace(ctx, trip)
		e.api.ReconcileTripPlaces(ctx)
		got, err := e.store.TripByID(ctx, trip.ID)
		if err != nil {
			t.Fatal(err)
		}
		if got.CountryCode != tc.want {
			t.Errorf("lookups down=%v: country = %q, want %q", tc.down, got.CountryCode, tc.want)
		}
	}
}
