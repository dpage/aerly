package geocode

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/time/rate"
)

// redactQuery strips the query string from a transport error before it travels
// any further. net/url's *url.Error prints the whole request URL, and a geocode
// request carries two things that must never reach a log: the API key, as the
// apiKey parameter, and the address being looked up, which belongs to somebody.
// The caller in planparts.go is careful to log the length of that text rather
// than the text, and was undone entirely by the error beside it quoting the
// lot: every geocoder timeout wrote the live key and a traveller's address into
// the journal in plaintext.
//
// The returned error keeps its Op and its wrapped cause, so errors.Is and the
// Timeout and Temporary behaviours go on working; only the URL is trimmed.
//
// Deliberately duplicated in internal/providers, which has the same problem on
// the Places endpoint. The two packages share nothing else, and inventing a
// dependency between them to hold twelve lines would be the worse trade; if you
// change one, change the other.
func redactQuery(err error) error {
	var ue *url.Error
	if !errors.As(err, &ue) {
		return err
	}
	redacted := "(redacted)"
	if u, perr := url.Parse(ue.URL); perr == nil {
		u.RawQuery = ""
		u.Fragment = ""
		redacted = u.String()
	}
	return &url.Error{Op: ue.Op, URL: redacted, Err: ue.Err}
}

// geoapifyRPS is Geoapify's documented free-tier ceiling. We self-limit rather
// than rely on being told off with a 429.
const geoapifyRPS = 5

const defaultGeoapifyBase = "https://api.geoapify.com"

// maxResponseBytes caps how much of a response we read before decoding, so a
// misbehaving/compromised endpoint can't stream an unbounded body into memory.
// Real search/reverse responses are a few KiB.
const maxResponseBytes = 1 << 20

// maxCacheEntries bounds each in-memory cache. Geocode keys derive from
// user-supplied free text / coordinates, so without a bound a user could grow
// the maps for the process lifetime. When the cap is hit the cache is cleared
// (a coarse but simple eviction for a best-effort cache).
const maxCacheEntries = 8192

// Geocoder is satisfied by *Geoapify; asserted here so a future signature drift
// fails at build time rather than at the call site.
var _ Geocoder = (*Geoapify)(nil)

// Geoapify geocodes via the Geoapify API. It is transport only: it ranks
// nothing and decides nothing, so all confidence policy lives in the resolver.
type Geoapify struct {
	APIKey  string
	BaseURL string
	HTTP    *http.Client

	limiter *rate.Limiter

	candMu    sync.RWMutex
	candCache map[string][]Candidate

	countryMu    sync.RWMutex
	countryCache map[string]string

	cityMu    sync.RWMutex
	cityCache map[string]cityAnswer
}

// cityAnswer is one cached ReverseCity result. A zero value is a cached miss.
type cityAnswer struct {
	city, country string
}

// NewGeoapify builds a Geoapify geocoder. A blank key yields a client that will
// fail every request; callers must not construct one without a key (main.go
// leaves the Geocoder nil instead, which every handler already guards for).
func NewGeoapify(apiKey string) *Geoapify {
	return &Geoapify{
		APIKey:       apiKey,
		BaseURL:      defaultGeoapifyBase,
		HTTP:         &http.Client{Timeout: 10 * time.Second},
		limiter:      rate.NewLimiter(rate.Every(time.Second/geoapifyRPS), 1),
		candCache:    map[string][]Candidate{},
		countryCache: map[string]string{},
		cityCache:    map[string]cityAnswer{},
	}
}

func (g *Geoapify) throttle(ctx context.Context) error { return g.limiter.Wait(ctx) }

// geoapifyResult mirrors the API's format=json response. Verified against a
// live response on 17 July 2026; do not change these tags without re-checking.
type geoapifyResult struct {
	Lat         float64 `json:"lat"`
	Lon         float64 `json:"lon"`
	Formatted   string  `json:"formatted"`
	CountryCode string  `json:"country_code"`
	City        string  `json:"city"`
	Country     string  `json:"country"`
	Rank        struct {
		Confidence float64 `json:"confidence"`
		MatchType  string  `json:"match_type"`
	} `json:"rank"`
	Datasource struct {
		SourceName string `json:"sourcename"`
	} `json:"datasource"`
}

type geoapifyResponse struct {
	Results []geoapifyResult `json:"results"`
}

func (q Query) cacheKey() string {
	b := &strings.Builder{}
	b.WriteString(q.Text)
	b.WriteByte(0)
	b.WriteString(q.CountryCode)
	b.WriteByte(0)
	b.WriteString(q.Type)
	b.WriteByte(0)
	if q.Bias != nil {
		fmt.Fprintf(b, "%.4f,%.4f", q.Bias.Lat, q.Bias.Lon)
	}
	b.WriteByte(0)
	b.WriteString(q.BiasCountry)
	b.WriteByte(0)
	b.WriteString(strconv.Itoa(q.Limit))
	return b.String()
}

// Candidates returns Geoapify's ranked results for a query. An empty slice
// means nothing matched (not an error); a non-nil error means the lookup
// failed and the caller must not treat it as a miss.
func (g *Geoapify) Candidates(ctx context.Context, q Query) ([]Candidate, error) {
	q.Text = strings.TrimSpace(q.Text)
	if q.Text == "" {
		return nil, nil
	}
	if q.Limit <= 0 {
		q.Limit = DefaultLimit
	}
	key := q.cacheKey()
	g.candMu.RLock()
	hit, found := g.candCache[key]
	g.candMu.RUnlock()
	if found {
		return hit, nil
	}
	if err := g.throttle(ctx); err != nil {
		return nil, err
	}

	vals := url.Values{
		"text":   {q.Text},
		"format": {"json"},
		"limit":  {strconv.Itoa(q.Limit)},
		"apiKey": {g.APIKey},
	}
	if q.CountryCode != "" {
		vals.Set("filter", "countrycode:"+strings.ToLower(q.CountryCode))
	}
	var bias []string // Geoapify ORs biases joined by "|"
	if q.Bias != nil {
		bias = append(bias, fmt.Sprintf("proximity:%v,%v", q.Bias.Lon, q.Bias.Lat))
	}
	if q.BiasCountry != "" {
		bias = append(bias, "countrycode:"+strings.ToLower(q.BiasCountry))
	}
	if len(bias) > 0 {
		vals.Set("bias", strings.Join(bias, "|"))
	}
	if q.Type != "" {
		vals.Set("type", q.Type)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet,
		g.BaseURL+"/v1/geocode/search?"+vals.Encode(), nil)
	if err != nil {
		return nil, err
	}
	resp, err := g.HTTP.Do(req)
	if err != nil {
		return nil, redactQuery(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("geoapify: status %d", resp.StatusCode)
	}
	var out geoapifyResponse
	if err := json.NewDecoder(io.LimitReader(resp.Body, maxResponseBytes)).Decode(&out); err != nil {
		return nil, err
	}
	cands := make([]Candidate, 0, len(out.Results))
	for _, r := range out.Results {
		cands = append(cands, Candidate{
			Lat: r.Lat, Lon: r.Lon,
			Confidence:  r.Rank.Confidence,
			MatchType:   r.Rank.MatchType,
			Formatted:   r.Formatted,
			CountryCode: strings.ToLower(strings.TrimSpace(r.CountryCode)),
			SourceName:  r.Datasource.SourceName,
		})
	}
	g.candMu.Lock()
	if len(g.candCache) >= maxCacheEntries {
		g.candCache = map[string][]Candidate{}
	}
	g.candCache[key] = cands
	g.candMu.Unlock()
	return cands, nil
}

// Geocode returns the top-ranked result for a query, applying no confidence
// policy. Callers wanting a confidence decision use Candidates + Choose.
func (g *Geoapify) Geocode(ctx context.Context, query, countryCode string) (float64, float64, bool, error) {
	cands, err := g.Candidates(ctx, Query{Text: query, CountryCode: countryCode, Limit: 1})
	if err != nil || len(cands) == 0 {
		return 0, 0, false, err
	}
	return cands[0].Lat, cands[0].Lon, true, nil
}

// Geneva airport's published coordinates are on its runway, where the nearest
// address is across the border in France. Its terminal is in Switzerland.
var (
	genevaRunway   = LatLon{46.2381, 6.1090}
	genevaTerminal = LatLon{46.2310, 6.1090}
)

// reversePoint returns the point to look up in place of the given one, which is
// the same point unless it is known to give the wrong country.
func reversePoint(lat, lon float64) (float64, float64) {
	const near = 0.0005 // about 50 m
	if math.Abs(lat-genevaRunway.Lat) < near && math.Abs(lon-genevaRunway.Lon) < near {
		return genevaTerminal.Lat, genevaTerminal.Lon
	}
	return lat, lon
}

// reverse fetches the first reverse-geocoding result for a coordinate.
func (g *Geoapify) reverse(ctx context.Context, lat, lon float64) (geoapifyResult, bool, error) {
	if err := g.throttle(ctx); err != nil {
		return geoapifyResult{}, false, err
	}
	lat, lon = reversePoint(lat, lon)
	vals := url.Values{
		"lat":    {strconv.FormatFloat(lat, 'f', -1, 64)},
		"lon":    {strconv.FormatFloat(lon, 'f', -1, 64)},
		"format": {"json"},
		"apiKey": {g.APIKey},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet,
		g.BaseURL+"/v1/geocode/reverse?"+vals.Encode(), nil)
	if err != nil {
		return geoapifyResult{}, false, err
	}
	resp, err := g.HTTP.Do(req)
	if err != nil {
		return geoapifyResult{}, false, redactQuery(err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return geoapifyResult{}, false, fmt.Errorf("geoapify: status %d", resp.StatusCode)
	}
	var out geoapifyResponse
	if err := json.NewDecoder(io.LimitReader(resp.Body, maxResponseBytes)).Decode(&out); err != nil {
		return geoapifyResult{}, false, err
	}
	if len(out.Results) == 0 {
		return geoapifyResult{}, false, nil
	}
	return out.Results[0], true, nil
}

// GeocodeCountry resolves a place to its lowercase ISO country code.
func (g *Geoapify) GeocodeCountry(ctx context.Context, query string) (string, bool, error) {
	query = strings.TrimSpace(query)
	if query == "" {
		return "", false, nil
	}
	g.countryMu.RLock()
	c, hit := g.countryCache[query]
	g.countryMu.RUnlock()
	if hit {
		return c, c != "", nil
	}
	cands, err := g.Candidates(ctx, Query{Text: query, Limit: 1})
	if err != nil {
		return "", false, err
	}
	code := ""
	if len(cands) > 0 {
		code = cands[0].CountryCode
	}
	g.storeCountry(query, code)
	return code, code != "", nil
}

// ReverseCountry resolves a coordinate to its lowercase ISO country code. ok is
// false when the point isn't in any country (e.g. open ocean).
func (g *Geoapify) ReverseCountry(ctx context.Context, lat, lon float64) (string, bool, error) {
	key := fmt.Sprintf("rev:%.5f,%.5f", lat, lon)
	g.countryMu.RLock()
	c, hit := g.countryCache[key]
	g.countryMu.RUnlock()
	if hit {
		return c, c != "", nil
	}
	r, ok, err := g.reverse(ctx, lat, lon)
	if err != nil {
		return "", false, err
	}
	code := ""
	if ok {
		code = strings.ToLower(strings.TrimSpace(r.CountryCode))
	}
	g.storeCountry(key, code)
	return code, code != "", nil
}

// ReversePlace resolves a coordinate to a "City, Country" label and its
// lowercase ISO country code. Not cached: called at most once per trip
// derivation, which is rare.
func (g *Geoapify) ReversePlace(ctx context.Context, lat, lon float64) (string, string, bool, error) {
	r, ok, err := g.reverse(ctx, lat, lon)
	if err != nil || !ok {
		return "", "", false, err
	}
	code := strings.ToLower(strings.TrimSpace(r.CountryCode))
	place := joinPlace(strings.TrimSpace(r.City), strings.TrimSpace(r.Country))
	return place, code, place != "", nil
}

// CityReverser is satisfied by *Geoapify. It is kept out of the Geocoder
// interface so the many test stubs of that interface need not grow a method
// they never use; callers type-assert for it instead.
type CityReverser interface {
	ReverseCity(ctx context.Context, lat, lon float64) (city, iso2 string, ok bool, err error)
}

var _ CityReverser = (*Geoapify)(nil)

// ReverseCity resolves a coordinate to its city name (as Geoapify gives it)
// and lowercase ISO country code, kept apart so travel history can count each.
// ok is true when a country came back; the city may still be blank, for a
// rural spot or at sea within territorial waters. Cached per coordinate
// rounded to about a metre, misses included, because the background sweep
// asks about the same airports and hotels many times over.
func (g *Geoapify) ReverseCity(ctx context.Context, lat, lon float64) (string, string, bool, error) {
	key := fmt.Sprintf("%.5f,%.5f", lat, lon)
	g.cityMu.RLock()
	a, hit := g.cityCache[key]
	g.cityMu.RUnlock()
	if hit {
		return a.city, a.country, a.country != "", nil
	}
	r, ok, err := g.reverse(ctx, lat, lon)
	if err != nil {
		return "", "", false, err
	}
	if ok {
		a = cityAnswer{
			city:    strings.TrimSpace(r.City),
			country: strings.ToLower(strings.TrimSpace(r.CountryCode)),
		}
	}
	// Without a country the city on its own is not something we can count,
	// so treat the whole answer as a miss.
	if a.country == "" {
		a = cityAnswer{}
	}
	g.cityMu.Lock()
	if len(g.cityCache) >= maxCacheEntries {
		g.cityCache = map[string]cityAnswer{}
	}
	g.cityCache[key] = a
	g.cityMu.Unlock()
	return a.city, a.country, a.country != "", nil
}

// joinPlace renders "City, Country", or whichever single part is known.
func joinPlace(city, country string) string {
	switch {
	case city != "" && country != "":
		return city + ", " + country
	case country != "":
		return country
	default:
		return city
	}
}

func (g *Geoapify) storeCountry(key, code string) {
	g.countryMu.Lock()
	if len(g.countryCache) >= maxCacheEntries {
		g.countryCache = map[string]string{}
	}
	g.countryCache[key] = code
	g.countryMu.Unlock()
}
