package geocode

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/dpage/aerly/internal/airports"
)

const searchFixture = `{"results":[
  {"lat":51.5,"lon":-0.14,"formatted":"Test Hotel, Example Street, London",
   "country_code":"gb","rank":{"confidence":0.95,"match_type":"full_match"},
   "datasource":{"sourcename":"openstreetmap"}},
  {"lat":52.4,"lon":-1.9,"formatted":"Test Hotel, Example Road, Birmingham",
   "country_code":"gb","rank":{"confidence":0.42,"match_type":"inner_part"},
   "datasource":{"sourcename":"openstreetmap"}}]}`

func newTestGeoapify(t *testing.T, body string, status int) (*Geoapify, *[]string) {
	t.Helper()
	var seen []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.URL.RawQuery)
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	g := NewGeoapify("test-key")
	g.BaseURL = srv.URL
	return g, &seen
}

func TestCandidatesParsesRanked(t *testing.T) {
	g, _ := newTestGeoapify(t, searchFixture, http.StatusOK)
	got, err := g.Candidates(context.Background(), Query{Text: "Test Hotel, London"})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(got) != 2 {
		t.Fatalf("want 2 candidates, got %d", len(got))
	}
	if got[0].Confidence != 0.95 || got[0].MatchType != "full_match" {
		t.Errorf("bad first candidate: %+v", got[0])
	}
	if got[0].Formatted != "Test Hotel, Example Street, London" {
		t.Errorf("bad formatted: %q", got[0].Formatted)
	}
	if got[0].SourceName != "openstreetmap" {
		t.Errorf("bad sourcename: %q", got[0].SourceName)
	}
}

func TestCandidatesSendsFilters(t *testing.T) {
	g, seen := newTestGeoapify(t, searchFixture, http.StatusOK)
	_, err := g.Candidates(context.Background(), Query{
		Text: "Test Hotel", CountryCode: "gb",
		Bias: &LatLon{Lat: 51.5, Lon: -0.14}, Type: "amenity", Limit: 5,
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	q := (*seen)[0]
	for _, want := range []string{
		"filter=countrycode%3Agb", "bias=proximity%3A-0.14%2C51.5",
		"type=amenity", "limit=5", "apiKey=test-key", "format=json",
	} {
		if !strings.Contains(q, want) {
			t.Errorf("query %q missing %q", q, want)
		}
	}
}

func TestCandidatesCombinesBiases(t *testing.T) {
	g, seen := newTestGeoapify(t, searchFixture, http.StatusOK)
	_, err := g.Candidates(context.Background(), Query{
		Text: "Wien Hbf", Bias: &LatLon{Lat: 51.5, Lon: -0.14}, BiasCountry: "AT",
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	q := (*seen)[0]
	if want := "bias=proximity%3A-0.14%2C51.5%7Ccountrycode%3Aat"; !strings.Contains(q, want) {
		t.Errorf("query %q missing %q", q, want)
	}
	if strings.Contains(q, "filter=") {
		t.Errorf("query %q: a country bias must not filter", q)
	}
}

func TestCandidatesErrorsOnBadStatus(t *testing.T) {
	g, _ := newTestGeoapify(t, `{}`, http.StatusTooManyRequests)
	if _, err := g.Candidates(context.Background(), Query{Text: "x"}); err == nil {
		t.Fatal("want an error on 429, got nil: a rate-limited provider must never look like a miss")
	}
}

func TestGeocodeReturnsTopCandidate(t *testing.T) {
	g, _ := newTestGeoapify(t, searchFixture, http.StatusOK)
	lat, lon, ok, err := g.Geocode(context.Background(), "Test Hotel, London", "")
	if err != nil || !ok {
		t.Fatalf("want a hit, got ok=%v err=%v", ok, err)
	}
	if lat != 51.5 || lon != -0.14 {
		t.Errorf("want the top candidate, got %v,%v", lat, lon)
	}
}

func TestGeocodeEmptyQueryIsMiss(t *testing.T) {
	g, _ := newTestGeoapify(t, searchFixture, http.StatusOK)
	if _, _, ok, err := g.Geocode(context.Background(), "   ", ""); ok || err != nil {
		t.Fatalf("blank query must miss without a request: ok=%v err=%v", ok, err)
	}
}

const reverseFixture = `{"results":[{"lat":51.5,"lon":-0.14,
  "city":"London","country":"United Kingdom","country_code":"gb",
  "formatted":"Example Street, London","rank":{"confidence":1,"match_type":"full_match"},
  "datasource":{"sourcename":"openstreetmap"}}]}`

func TestReversePlace(t *testing.T) {
	g, _ := newTestGeoapify(t, reverseFixture, http.StatusOK)
	place, iso, ok, err := g.ReversePlace(context.Background(), 51.5, -0.14)
	if err != nil || !ok {
		t.Fatalf("want a hit: ok=%v err=%v", ok, err)
	}
	if place != "London, United Kingdom" || iso != "gb" {
		t.Errorf("got %q / %q", place, iso)
	}
}

func TestReverseCountry(t *testing.T) {
	g, _ := newTestGeoapify(t, reverseFixture, http.StatusOK)
	iso, ok, err := g.ReverseCountry(context.Background(), 51.5, -0.14)
	if err != nil || !ok || iso != "gb" {
		t.Fatalf("got %q ok=%v err=%v", iso, ok, err)
	}
}

func TestGeocodeCountry(t *testing.T) {
	g, _ := newTestGeoapify(t, searchFixture, http.StatusOK)
	iso, ok, err := g.GeocodeCountry(context.Background(), "Test Hotel, London")
	if err != nil || !ok || iso != "gb" {
		t.Fatalf("got %q ok=%v err=%v", iso, ok, err)
	}
}

func TestReversePlaceOceanIsMiss(t *testing.T) {
	g, _ := newTestGeoapify(t, `{"results":[]}`, http.StatusOK)
	if _, _, ok, err := g.ReversePlace(context.Background(), 0, 0); ok || err != nil {
		t.Fatalf("open ocean must miss cleanly: ok=%v err=%v", ok, err)
	}
}

// TestReverseCountryOceanIsMiss mirrors TestReversePlaceOceanIsMiss for
// ReverseCountry: a coordinate with no reverse result (open ocean) must miss
// cleanly rather than error. Ported from the deleted Nominatim test
// TestNominatimReverseCountry_NoResult so the provider-agnostic guarantee
// stays covered.
func TestReverseCountryOceanIsMiss(t *testing.T) {
	g, _ := newTestGeoapify(t, `{"results":[]}`, http.StatusOK)
	if iso, ok, err := g.ReverseCountry(context.Background(), 0, 0); ok || err != nil || iso != "" {
		t.Fatalf("open ocean must miss cleanly: iso=%q ok=%v err=%v", iso, ok, err)
	}
}

// --- Cache-hit coverage ---
//
// The deleted Nominatim tests (TestNominatimGeocodeAndCache,
// TestNominatimGeocodeCountry, TestNominatimReverseCountry) each asserted that
// a repeat lookup is served from candCache/countryCache without a second HTTP
// call. Geoapify self-limits to geoapifyRPS rather than relying on a 429 to
// tell it off, so an untested cache is exactly the kind of thing that
// regresses silently and re-introduces the rate-limit risk the cache exists
// to avoid.

func TestCandidatesCachesRepeatLookup(t *testing.T) {
	g, seen := newTestGeoapify(t, searchFixture, http.StatusOK)
	q := Query{Text: "Test Hotel, London"}
	if _, err := g.Candidates(context.Background(), q); err != nil {
		t.Fatalf("first lookup: %v", err)
	}
	if _, err := g.Candidates(context.Background(), q); err != nil {
		t.Fatalf("second (cached) lookup: %v", err)
	}
	if got := len(*seen); got != 1 {
		t.Errorf("HTTP requests = %d, want 1 (second lookup should be served from candCache)", got)
	}
}

// TestCandidatesCachesMissWithoutRefetch pins down why the cache stores a
// negative result at all: a query with no matches must be remembered as a
// miss and replayed from cache, not re-fetched on every repeat.
func TestCandidatesCachesMissWithoutRefetch(t *testing.T) {
	g, seen := newTestGeoapify(t, `{"results":[]}`, http.StatusOK)
	q := Query{Text: "Nowhere At All"}
	got1, err := g.Candidates(context.Background(), q)
	if err != nil || len(got1) != 0 {
		t.Fatalf("first lookup: got %d candidates, err=%v, want an empty miss", len(got1), err)
	}
	got2, err := g.Candidates(context.Background(), q)
	if err != nil || len(got2) != 0 {
		t.Fatalf("second lookup: got %d candidates, err=%v, want the cached empty miss", len(got2), err)
	}
	if got := len(*seen); got != 1 {
		t.Errorf("HTTP requests = %d, want 1 (the miss should be cached, not re-fetched)", got)
	}
}

func TestGeocodeCountryCachesRepeatLookup(t *testing.T) {
	g, seen := newTestGeoapify(t, searchFixture, http.StatusOK)
	if _, ok, err := g.GeocodeCountry(context.Background(), "Test Hotel, London"); err != nil || !ok {
		t.Fatalf("first lookup: ok=%v err=%v", ok, err)
	}
	if _, ok, err := g.GeocodeCountry(context.Background(), "Test Hotel, London"); err != nil || !ok {
		t.Fatalf("second (cached) lookup: ok=%v err=%v", ok, err)
	}
	if got := len(*seen); got != 1 {
		t.Errorf("HTTP requests = %d, want 1 (second lookup should be served from countryCache)", got)
	}
}

// TestGeocodeCountryCachesMissWithoutRefetch mirrors the Candidates miss-cache
// test for the country cache: a place with no country (or no match at all)
// must be remembered as a miss.
func TestGeocodeCountryCachesMissWithoutRefetch(t *testing.T) {
	g, seen := newTestGeoapify(t, `{"results":[]}`, http.StatusOK)
	if code, ok, err := g.GeocodeCountry(context.Background(), "Nowhere At All"); err != nil || ok || code != "" {
		t.Fatalf("first lookup: code=%q ok=%v err=%v, want a clean miss", code, ok, err)
	}
	if code, ok, err := g.GeocodeCountry(context.Background(), "Nowhere At All"); err != nil || ok || code != "" {
		t.Fatalf("second lookup: code=%q ok=%v err=%v, want the cached miss", code, ok, err)
	}
	if got := len(*seen); got != 1 {
		t.Errorf("HTTP requests = %d, want 1 (the miss should be cached, not re-fetched)", got)
	}
}

func TestReverseCountryCachesRepeatLookup(t *testing.T) {
	g, seen := newTestGeoapify(t, reverseFixture, http.StatusOK)
	if _, ok, err := g.ReverseCountry(context.Background(), 51.5, -0.14); err != nil || !ok {
		t.Fatalf("first lookup: ok=%v err=%v", ok, err)
	}
	if _, ok, err := g.ReverseCountry(context.Background(), 51.5, -0.14); err != nil || !ok {
		t.Fatalf("second (cached) lookup: ok=%v err=%v", ok, err)
	}
	if got := len(*seen); got != 1 {
		t.Errorf("HTTP requests = %d, want 1 (second lookup should be served from countryCache)", got)
	}
}

// TestReverseCountryCachesMissWithoutRefetch mirrors
// TestNominatimReverseCountry_NoResult's cache assertion: an open-ocean
// coordinate must be remembered as a miss and replayed from cache.
func TestReverseCountryCachesMissWithoutRefetch(t *testing.T) {
	g, seen := newTestGeoapify(t, `{"results":[]}`, http.StatusOK)
	if code, ok, err := g.ReverseCountry(context.Background(), 0, 0); err != nil || ok || code != "" {
		t.Fatalf("first lookup: code=%q ok=%v err=%v, want a clean miss", code, ok, err)
	}
	if code, ok, err := g.ReverseCountry(context.Background(), 0, 0); err != nil || ok || code != "" {
		t.Fatalf("second lookup: code=%q ok=%v err=%v, want the cached miss", code, ok, err)
	}
	if got := len(*seen); got != 1 {
		t.Errorf("HTTP requests = %d, want 1 (the miss should be cached, not re-fetched)", got)
	}
}

// --- reverse() error-path coverage ---
//
// The deleted TestReverseCountry_Errors and TestReversePlace_Errors covered
// the /reverse endpoint's non-200 status, malformed JSON, and a transport-
// level Do() failure. Only the /search path (TestCandidatesErrorsOnBadStatus)
// had an equivalent test; nothing exercised reverse()'s error handling. A
// failed lookup must surface as a non-nil error and must NOT be reported as
// an ok=false miss: a miss means "not in any country" (open ocean), whereas
// an error means "we couldn't find out" (e.g. rate-limited). Conflating the
// two would let a rate-limited API masquerade as a nonexistent place, which
// is the exact bug class this migration exists to eliminate.

// newErrorTestGeoapify returns a Geoapify that answers every request with the
// given status and body.
func newErrorTestGeoapify(t *testing.T, status int, body string) *Geoapify {
	t.Helper()
	g, _ := newTestGeoapify(t, body, status)
	return g
}

// newDoErrorTestGeoapify returns a Geoapify pointed at an already-closed
// server, so HTTP.Do fails at the transport level rather than returning a
// response.
func newDoErrorTestGeoapify(t *testing.T) *Geoapify {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	url := srv.URL
	srv.Close()
	g := NewGeoapify("test-key")
	g.BaseURL = url
	return g
}

func TestReverseCountryErrors(t *testing.T) {
	t.Run("non-200", func(t *testing.T) {
		g := newErrorTestGeoapify(t, http.StatusTooManyRequests, `{}`)
		if code, ok, err := g.ReverseCountry(context.Background(), 51.5, -0.1); err == nil || ok {
			t.Errorf("got code=%q ok=%v err=%v, want an error on a bad status, not a miss", code, ok, err)
		}
	})
	t.Run("bad json", func(t *testing.T) {
		g := newErrorTestGeoapify(t, http.StatusOK, "not json")
		if code, ok, err := g.ReverseCountry(context.Background(), 51.5, -0.1); err == nil || ok {
			t.Errorf("got code=%q ok=%v err=%v, want a decode error, not a miss", code, ok, err)
		}
	})
	t.Run("do error", func(t *testing.T) {
		g := newDoErrorTestGeoapify(t)
		if code, ok, err := g.ReverseCountry(context.Background(), 51.5, -0.1); err == nil || ok {
			t.Errorf("got code=%q ok=%v err=%v, want a transport error, not a miss", code, ok, err)
		}
	})
}

func TestReversePlaceErrors(t *testing.T) {
	t.Run("non-200", func(t *testing.T) {
		g := newErrorTestGeoapify(t, http.StatusInternalServerError, `{}`)
		if place, code, ok, err := g.ReversePlace(context.Background(), 51.5, -0.1); err == nil || ok {
			t.Errorf("got place=%q code=%q ok=%v err=%v, want an error on a bad status, not a miss", place, code, ok, err)
		}
	})
	t.Run("bad json", func(t *testing.T) {
		g := newErrorTestGeoapify(t, http.StatusOK, "nope")
		if place, code, ok, err := g.ReversePlace(context.Background(), 51.5, -0.1); err == nil || ok {
			t.Errorf("got place=%q code=%q ok=%v err=%v, want a decode error, not a miss", place, code, ok, err)
		}
	})
	t.Run("do error", func(t *testing.T) {
		g := newDoErrorTestGeoapify(t)
		if place, code, ok, err := g.ReversePlace(context.Background(), 51.5, -0.1); err == nil || ok {
			t.Errorf("got place=%q code=%q ok=%v err=%v, want a transport error, not a miss", place, code, ok, err)
		}
	})
}

// countingGeoapify answers every reverse request with body and counts them, so
// a test can tell a cache hit from a fresh request.
func countingGeoapify(t *testing.T, body string, status int) (*Geoapify, *int) {
	t.Helper()
	calls := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	g := NewGeoapify("test-key")
	g.BaseURL = srv.URL
	return g, &calls
}

func TestReverseCityHitIsCached(t *testing.T) {
	g, calls := countingGeoapify(t, reverseFixture, http.StatusOK)
	for i := 0; i < 2; i++ {
		city, iso, ok, err := g.ReverseCity(context.Background(), 51.5, -0.14)
		if err != nil || !ok || city != "London" || iso != "gb" {
			t.Fatalf("lookup %d: got %q %q ok=%v err=%v", i, city, iso, ok, err)
		}
	}
	// A coordinate that rounds to the same 5 dp key is the same place.
	if _, _, ok, err := g.ReverseCity(context.Background(), 51.500001, -0.140001); err != nil || !ok {
		t.Fatalf("rounded lookup: ok=%v err=%v", ok, err)
	}
	if *calls != 1 {
		t.Fatalf("made %d requests, want 1", *calls)
	}
}

func TestReverseCityCountryWithoutCity(t *testing.T) {
	g, _ := countingGeoapify(t, `{"results":[{"country_code":"IS","country":"Iceland"}]}`, http.StatusOK)
	city, iso, ok, err := g.ReverseCity(context.Background(), 64.9, -18.6)
	if err != nil || !ok || city != "" || iso != "is" {
		t.Fatalf("got %q %q ok=%v err=%v, want a country-only hit", city, iso, ok, err)
	}
}

func TestReverseCityMissIsCached(t *testing.T) {
	for name, body := range map[string]string{
		"no results":    `{"results":[]}`,
		"city, no code": `{"results":[{"city":"Nowhere"}]}`,
	} {
		t.Run(name, func(t *testing.T) {
			g, calls := countingGeoapify(t, body, http.StatusOK)
			for i := 0; i < 2; i++ {
				city, iso, ok, err := g.ReverseCity(context.Background(), 0, 0)
				if err != nil || ok || city != "" || iso != "" {
					t.Fatalf("lookup %d: got %q %q ok=%v err=%v, want a miss", i, city, iso, ok, err)
				}
			}
			if *calls != 1 {
				t.Fatalf("made %d requests, want 1", *calls)
			}
		})
	}
}

func TestReverseCityErrorIsNotCached(t *testing.T) {
	g, calls := countingGeoapify(t, `{}`, http.StatusTooManyRequests)
	for i := 0; i < 2; i++ {
		if city, iso, ok, err := g.ReverseCity(context.Background(), 51.5, -0.14); err == nil || ok {
			t.Fatalf("lookup %d: got %q %q ok=%v err=%v, want an error", i, city, iso, ok, err)
		}
	}
	// An error is "we could not find out", so each attempt asks again.
	if *calls != 2 {
		t.Fatalf("made %d requests, want 2", *calls)
	}
}

func TestReverseCityCacheIsBounded(t *testing.T) {
	g, _ := countingGeoapify(t, reverseFixture, http.StatusOK)
	for i := 0; i < maxCacheEntries; i++ {
		g.cityCache[fmt.Sprintf("k%d", i)] = cityAnswer{}
	}
	if _, _, ok, err := g.ReverseCity(context.Background(), 51.5, -0.14); err != nil || !ok {
		t.Fatalf("ok=%v err=%v", ok, err)
	}
	if len(g.cityCache) != 1 {
		t.Fatalf("cache holds %d entries after the cap, want 1", len(g.cityCache))
	}
}

// TestReverseGenevaAirport checks Geneva airport's published coordinates, whose
// nearest address is in France, are looked up at its terminal in Switzerland,
// and that a point elsewhere near the airport is looked up as it is.
func TestReverseGenevaAirport(t *testing.T) {
	lat, lon, ok := airports.Lookup("GVA")
	if !ok {
		t.Fatal("GVA is not in the airport table")
	}
	for _, tc := range []struct {
		name     string
		lat, lon float64
		want     string
	}{
		{"airport table", lat, lon, "lat=46.231&"},
		{"older data", 46.2381, 6.109, "lat=46.231&"},
		{"Ferney-Voltaire", 46.2556, 6.1081, "lat=46.2556&"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			g, seen := newTestGeoapify(t, reverseFixture, http.StatusOK)
			if _, _, err := g.ReverseCountry(context.Background(), tc.lat, tc.lon); err != nil {
				t.Fatal(err)
			}
			if len(*seen) != 1 || !strings.Contains((*seen)[0], tc.want) {
				t.Errorf("queries = %v, want one containing %q", *seen, tc.want)
			}
		})
	}
}
