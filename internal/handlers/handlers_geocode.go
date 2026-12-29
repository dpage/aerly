package handlers

import (
	"cmp"
	"context"
	"log/slog"
	"strings"
	"time"

	"github.com/dpage/aerly/internal/geocode"
	"github.com/dpage/aerly/internal/store"
)

// geocodePlanAsync fills any missing start/end coordinates on a plan's parts
// from their addresses, then anchors any still-floating local times to the real
// timezone of their coordinates, in the background and best-effort. It's a
// no-op without a configured geocoder (e.g. in tests). On success it
// republishes the plan so open clients pick up the changes over SSE. The
// per-part work lives in geocode.PlanParts so the email-ingest path can reuse it.
func (a *API) geocodePlanAsync(tripID, planID int64) {
	if a.GeoResolver == nil {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		changed, err := geocode.PlanParts(ctx, a.Store, a.GeoResolver, planID)
		if err != nil {
			return
		}
		if changed {
			a.publishPlanUpdated(ctx, tripID, planID)
			slog.Debug("geocoded + tz-anchored plan parts", "plan", planID)
		}
	}()
}

// tripCountryUnknown is the sentinel stored when a trip's place geocodes but no
// country comes back — so the lazy/backfill trigger doesn't re-query it forever.
// The FE treats it (like "") as "no flag".
const tripCountryUnknown = "zz"

// deriveTripCountryAsync derives a trip's ISO country code from its destination
// (falling back to its name) and caches it on the trip, in the background and
// best-effort. A no-op without a geocoder or when the country is already set. On
// success it republishes the trip so open clients (the trip list) pick up the
// flag without a manual reload.
func (a *API) deriveTripCountryAsync(tripID int64) {
	if a.Geocoder == nil {
		return
	}
	go func() {
		// Reverse-geocoding several endpoints at ~1 req/s can exceed 30s for a
		// busy trip, so allow a minute.
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		t, err := a.Store.TripByID(ctx, tripID)
		if err != nil || t.CountryCode != "" {
			return
		}
		code, ok, err := a.deriveTripCountry(ctx, t)
		if err != nil {
			return
		}
		if !ok {
			code = tripCountryUnknown
		}
		if err := a.Store.SetTripCountry(ctx, tripID, code); err != nil {
			return
		}
		a.publishTripUpdated(ctx, tripID)
	}()
}

// awayResult is where a trip goes, as tripAway decides it. coord is a
// representative point within that country, for reverse-geocoding a "City,
// Country" label; hasCoord is false when the country came from the stated
// destination and nothing is plotted there.
type awayResult struct {
	code     string // winning country, lowercase ISO 3166-1 alpha-2
	coord    [2]float64
	hasCoord bool
}

// tripAway decides which country a trip goes to, from its plan parts'
// reverse-geocoded endpoints and how long it spends in each country (see
// tripStays). In order of preference:
//
//  1. The heaviest country other than the origin that the trip stays in for at
//     least minAwayStay. The origin is passed over even when it is heavier, so
//     a trip that starts with days at home, or passes back through home
//     between two visits, still flies the away flag.
//  2. The country of the trip's stated destination, if the trip has plans there
//     or the destination names it (see statedCountryNamed). By now every other
//     country was only passed through, so what the traveller says beats a
//     layover.
//  3. The origin, when the trip left it, came back and stayed: a destination in
//     the home country reached by changing planes abroad.
//  4. The heaviest country other than the origin (a day trip, or a flight out
//     with nothing recorded after it), then the origin itself.
//
// ok is false when nothing is plotted. err means a lookup it depended on failed,
// most often the stated destination's: guessing without it could store a layover,
// or a country the trip never visits, for good.
func (a *API) tripAway(ctx context.Context, t *store.Trip) (awayResult, bool, error) {
	if a.Geocoder == nil {
		return awayResult{}, false, nil
	}
	dwells, err := a.Store.TripPartDwells(ctx, t.ID)
	if err != nil || len(dwells) == 0 {
		return awayResult{}, false, err
	}
	s := a.tripStays(ctx, dwells)
	if len(s.order) == 0 {
		return awayResult{}, false, nil
	}
	result := func(code string) (awayResult, bool, error) {
		coord, plotted := s.repCoord[code]
		return awayResult{code: code, coord: coord, hasCoord: plotted}, true, nil
	}
	if code := s.heaviestAway(minAwayStay.Seconds()); code != "" {
		return result(code)
	}
	code, ok, err := a.statedCountry(ctx, t)
	if err != nil {
		return awayResult{}, false, err
	}
	if ok && s.weight[code] == 0 {
		// Nothing in the trip is there, so make sure of it.
		if ok, err = a.statedCountryNamed(ctx, t); err != nil {
			return awayResult{}, false, err
		}
	}
	if ok {
		return result(code)
	}
	if s.returnStay >= minAwayStay.Seconds() {
		return awayResult{code: s.origin, coord: s.returnCoord, hasCoord: true}, true, nil
	}
	if code := s.heaviestAway(0); code != "" {
		return result(code)
	}
	return result(s.origin)
}

// minAwayStay is how long a trip must spend in a country, without leaving it,
// for that to count as going there rather than changing planes. A day is the
// airlines' usual line between a connection and a stopover.
const minAwayStay = 24 * time.Hour

// tripStays is how long a trip spends in each country its plans plot.
//
// weight adds up the duration of every endpoint's part, so a week in a hotel
// outweighs the cab rides and flights at either end. A part with no duration
// still counts by presence (a one-second floor), so a trip of instantaneous
// markers degrades to a simple majority; ties go to the earliest part. When the
// country's visits (see addVisits) come to more than that, because a hotel was
// never plotted, their total is the weight instead.
//
// stay is the longest unbroken time in the country: one part wholly inside it,
// or one visit. It tells a destination from a layover, which the weights of the
// flights alone can't.
type tripStays struct {
	order    []string // countries, in the order first plotted
	weight   map[string]float64
	stay     map[string]float64
	repCoord map[string][2]float64 // a point from the country's longest part
	origin   string
	// returnStay is the longest stay in the origin country after coming back
	// into it from another, and returnCoord where that stay began.
	returnStay  float64
	returnCoord [2]float64
}

// tripStays reverse-geocodes the parts' endpoints, which must be in
// chronological order, and totals the time spent in each country.
func (a *API) tripStays(ctx context.Context, dwells []store.TripPartDwell) tripStays {
	s := tripStays{
		weight:   map[string]float64{},
		stay:     map[string]float64{},
		repCoord: map[string][2]float64{},
	}
	longest := map[string]float64{}
	country := func(c *[2]float64, w float64) string {
		if c == nil {
			return ""
		}
		code, ok, err := a.Geocoder.ReverseCountry(ctx, c[0], c[1])
		if err != nil || !ok || code == "" {
			return ""
		}
		if s.weight[code] == 0 {
			s.order = append(s.order, code)
		}
		s.weight[code] += w
		// Keep a coordinate from each country's longest single part, so a
		// reverse-geocoded label names where time was actually spent rather
		// than a fly-through.
		if w > longest[code] {
			longest[code], s.repCoord[code] = w, *c
		}
		return code
	}
	parts := make([]placedPart, 0, len(dwells))
	for _, d := range dwells {
		w := max(d.Seconds, 1)
		p := placedPart{dwell: d, from: country(d.Start, w), to: country(d.End, w)}
		p.moves = isJourney(d.PlanType) || d.Start != nil && d.End != nil && *d.Start != *d.End
		if !p.moves {
			// Spent in one place, whichever of its points is plotted.
			p.from = cmp.Or(p.from, p.to)
			p.to = p.from
		}
		if p.from != "" && p.from == p.to {
			s.stay[p.from] = max(s.stay[p.from], d.Seconds)
		}
		// The origin is where the first journey departs from, NOT merely the
		// earliest plotted endpoint: a hotel's nominal check-in time can sort
		// ahead of the outbound flight, which would make the destination look
		// like home.
		if p.moves && s.origin == "" {
			s.origin = p.from
		}
		parts = append(parts, p)
	}
	// A trip with no journey (a lone hotel) falls back to that endpoint.
	if s.origin == "" && len(s.order) > 0 {
		s.origin = s.order[0]
	}
	s.addVisits(parts)
	return s
}

// isJourney reports whether a plan type moves the traveller from place to place.
func isJourney(planType string) bool {
	return planType == "flight" || planType == "train" || planType == "ground"
}

// placedPart is a part with the countries it starts and ends in, "" when not
// known. moves is false for one spent in a single place, such as a hotel.
type placedPart struct {
	from, to string
	moves    bool
	dwell    store.TripPartDwell
}

// end is when the part finishes, or when it starts if that isn't known.
func (p placedPart) end() time.Time {
	if p.dwell.EndsAt != nil {
		return *p.dwell.EndsAt
	}
	return p.dwell.StartsAt
}

// addVisits works out the time spent in each country between journeys, which
// covers a hotel that was never plotted. A visit starts when a journey crosses
// into the country. It lasts until the last time a part shows the traveller to
// be there, and never beyond the journey that takes them elsewhere. The parts
// must be in chronological order.
func (s *tripStays) addVisits(parts []placedPart) {
	var in string // the country being visited, "" when not known
	var since, until time.Time
	var entry [2]float64
	visited := map[string]float64{}
	finish := func() {
		if in == "" {
			return
		}
		length := max(until.Sub(since).Seconds(), 0)
		visited[in] += length
		s.stay[in] = max(s.stay[in], length)
		if in == s.origin && length > s.returnStay {
			s.returnStay, s.returnCoord = length, entry
		}
	}
	for _, p := range parts {
		if !p.moves && p.from != in {
			continue // a nominal check-in time can precede the journey there
		}
		seen := p.dwell.StartsAt // when the part shows the traveller to be there
		if p.to == in {
			seen = p.end()
		}
		// Local travel, or a journey with an end missing, which is as likely to
		// be a taxi to an address that was never plotted as a departure.
		if (p.from == in || p.from == "") && (p.to == in || p.to == "") {
			if (p.from != "" || p.to != "") && seen.After(until) {
				until = seen
			}
			continue
		}
		if p.from == in || until.After(p.dwell.StartsAt) {
			until = p.dwell.StartsAt
		}
		finish()
		in = ""
		if p.to != p.from && p.to != "" {
			in, entry, since, until = p.to, *p.dwell.End, p.end(), p.end()
		}
	}
	finish()
	for code, length := range visited {
		s.weight[code] = max(s.weight[code], length)
	}
}

// heaviestAway returns the heaviest country other than the origin with an
// unbroken stay of at least minStay seconds, or "" if there is none.
func (s *tripStays) heaviestAway(minStay float64) string {
	best := ""
	for _, code := range s.order {
		if code == s.origin || s.stay[code] < minStay {
			continue
		}
		if best == "" || s.weight[code] > s.weight[best] {
			best = code
		}
	}
	return best
}

// statedCountry geocodes the country of the trip's stated destination. It
// deliberately NEVER geocodes the trip name: a freeform name like "50's,
// Hopefully" matches a spurious place (a road in Oregon), flying the wrong flag.
// ok is false when none is stated or it has no country; err reports a failed
// lookup, which is worth trying again.
func (a *API) statedCountry(ctx context.Context, t *store.Trip) (string, bool, error) {
	dest := strings.TrimSpace(t.Destination)
	if dest == "" {
		return "", false, nil
	}
	code, ok, err := a.Geocoder.GeocodeCountry(ctx, dest)
	return code, err == nil && ok && code != "", err
}

// countryShortNames gives the other names people use for a country, in lower
// case, by the name the geocoder uses.
var countryShortNames = map[string][]string{
	"united kingdom":           {"uk"},
	"united states of america": {"united states", "usa", "us"},
}

// statedCountryNamed reports whether the trip's stated destination ends with the
// name of the country it was looked up to be in ("Lyon, France"). A bare place
// name often exists in several countries, and the geocoder's first match can be
// one the trip goes nowhere near: "Mora, Northern Cyprus" matches Mora in Spain.
func (a *API) statedCountryNamed(ctx context.Context, t *store.Trip) (bool, error) {
	dest := strings.TrimSpace(t.Destination)
	// The same query as GeocodeCountry makes, so the geocoder has it cached.
	cands, err := a.Geocoder.Candidates(ctx, geocode.Query{Text: dest, Limit: 1})
	if err != nil || len(cands) == 0 {
		return false, err
	}
	formatted := cands[0].Formatted
	country := strings.ToLower(strings.TrimSpace(formatted[strings.LastIndex(formatted, ",")+1:]))
	if country == "" {
		return false, nil
	}
	dest = " " + strings.ToLower(strings.ReplaceAll(dest, ",", " "))
	for _, name := range append([]string{country}, countryShortNames[country]...) {
		if strings.HasSuffix(dest, " "+name) {
			return true, nil
		}
	}
	return false, nil
}

// deriveTripCountry picks a trip's flag country from where its plans take it
// (see tripAway), or from the stated destination when nothing's plotted. ok is
// false when nothing resolved (caller stores the "zz" sentinel so it isn't
// re-queried forever), and err means the lookup failed, so the caller leaves
// the flag as it is to be tried again.
func (a *API) deriveTripCountry(ctx context.Context, t *store.Trip) (string, bool, error) {
	if away, ok, err := a.tripAway(ctx, t); ok || err != nil {
		return away.code, ok, err
	}
	return a.statedCountry(ctx, t)
}

// deriveTripDestination reverse-geocodes the trip's away end (see tripAway) to a
// "City, Country" label plus its ISO country code, so the destination and the
// flag are derived from the same place and always agree. ok is false when there
// is no plotted point to label (the caller leaves the destination as it is); the
// country may still be known, from the stated destination. A no-op without a
// geocoder.
func (a *API) deriveTripDestination(ctx context.Context, t *store.Trip) (string, string, bool) {
	away, ok, err := a.tripAway(ctx, t)
	if err != nil || !ok || !away.hasCoord {
		return "", away.code, false
	}
	place, code, ok, err := a.Geocoder.ReversePlace(ctx, away.coord[0], away.coord[1])
	if err != nil || !ok {
		return "", "", false
	}
	return place, code, true
}

// deriveAndStoreTripPlace fills a trip's destination (and, when blank, its flag
// country) from where its plans spend their time. Best-effort; returns true if
// it wrote anything so the caller can republish. The destination is set only
// when currently blank, never clobbering a user-stated one (the conditional
// UPDATE enforces this even against a concurrent edit). The flag is kept
// consistent with the destination: when we derive a country it adopts it
// (correcting an empty/stale/origin code); otherwise, when the flag is unset or
// the "zz" unknown sentinel, it falls back to the per-country dwell aggregation.
func (a *API) deriveAndStoreTripPlace(ctx context.Context, t *store.Trip) bool {
	changed := false
	dest, code, ok := a.deriveTripDestination(ctx, t)
	if ok && strings.TrimSpace(t.Destination) == "" {
		if set, err := a.Store.SetTripDestination(ctx, t.ID, dest); err == nil && set {
			t.Destination = dest
			changed = true
		}
	}
	switch {
	case code != "":
		// Align the flag with the destination we display, correcting an empty,
		// stale ("zz"), or origin country code.
		if t.CountryCode != code {
			if err := a.Store.SetTripCountry(ctx, t.ID, code); err == nil {
				t.CountryCode = code
				changed = true
			}
		}
	case t.CountryCode == "" || t.CountryCode == tripCountryUnknown:
		c, dok, err := a.deriveTripCountry(ctx, t)
		if err != nil {
			return changed
		}
		if !dok {
			c = tripCountryUnknown
		}
		if t.CountryCode != c {
			if err := a.Store.SetTripCountry(ctx, t.ID, c); err == nil {
				t.CountryCode = c
				changed = true
			}
		}
	}
	return changed
}

// BackfillTripDestinations fills a destination (and flag) for trips that have
// none — e.g. imported from a calendar, whose feeds carry no destination field —
// from where their plans spend the most time. Best-effort, idempotent, paced by
// the geocoder; a no-op without one. Runs at startup after part coordinates are
// backfilled, so the dwell locations are already plotted.
func (a *API) BackfillTripDestinations(ctx context.Context) {
	if a.Geocoder == nil {
		return
	}
	trips, err := a.Store.TripsNeedingDestination(ctx)
	if err != nil {
		slog.Warn("destination backfill: query failed", "err", err)
		return
	}
	var fixed int
	for _, t := range trips {
		if a.deriveAndStoreTripPlace(ctx, t) {
			fixed++
			a.publishTripUpdated(ctx, t.ID)
		}
	}
	if fixed > 0 {
		slog.Info("destination backfill: derived trip destinations", "trips", fixed)
	}
}

// ReconcileTripPlaces re-derives the flag of trips whose place was settled
// before the away-end derivation existed — when a flag could be computed against
// half-geocoded plans (e.g. before a hotel's address geocoded) and then frozen,
// because the country/destination backfills only ever touch trips whose field is
// still blank. It runs once per trip (gated by place_reconciled) so restarts
// don't re-geocode the whole history.
//
// The flag (country_code) is only ever machine-derived, so it's re-derived and
// overwritten freely. The destination is never touched: nothing records whether
// the user typed it, and one in the home country is as likely to be right as not
// (a trip there by way of a stopover abroad). Best-effort, paced by the
// geocoder; a no-op without one. Runs at startup after coordinates, countries and
// destinations are backfilled, so the dwell data is complete.
func (a *API) ReconcileTripPlaces(ctx context.Context) {
	if a.Geocoder == nil {
		return
	}
	trips, err := a.Store.TripsNeedingPlaceReconcile(ctx)
	if err != nil {
		slog.Warn("place reconcile: query failed", "err", err)
		return
	}
	var flags int
	for _, t := range trips {
		away, ok, err := a.tripAway(ctx, t)
		if err != nil || !ok {
			// Nothing resolved this pass, or a lookup failed; leave it unmarked
			// to retry later, rather than freezing an underived flag.
			continue
		}
		changed := false
		if away.code != t.CountryCode {
			if err := a.Store.SetTripCountry(ctx, t.ID, away.code); err == nil {
				t.CountryCode = away.code
				flags++
				changed = true
			}
		}
		if err := a.Store.MarkTripPlaceReconciled(ctx, t.ID); err != nil {
			slog.Warn("place reconcile: mark failed", "err", err, "trip", t.ID)
		}
		if changed {
			a.publishTripUpdated(ctx, t.ID)
		}
	}
	if flags > 0 {
		slog.Info("place reconcile: corrected trips", "flags", flags)
	}
}

// BackfillTripCountries derives the ISO country code for any trip that doesn't
// have one yet (e.g. created before the flag feature, or via email ingest).
// Best-effort, idempotent, paced by the geocoder's rate limit; a no-op without a
// geocoder. Runs in the background at startup.
func (a *API) BackfillTripCountries(ctx context.Context) {
	if a.Geocoder == nil {
		return
	}
	trips, err := a.Store.TripsNeedingCountry(ctx)
	if err != nil {
		slog.Warn("country backfill: query failed", "err", err)
		return
	}
	var fixed int
	for _, t := range trips {
		code, ok, err := a.deriveTripCountry(ctx, t)
		if err != nil {
			slog.Warn("country backfill: lookup failed", "err", err, "trip", t.ID)
			continue
		}
		if !ok {
			code = tripCountryUnknown
		}
		if err := a.Store.SetTripCountry(ctx, t.ID, code); err == nil {
			fixed++
		}
	}
	if fixed > 0 {
		slog.Info("country backfill: derived trip countries", "trips", fixed)
	}
}

// BackfillPartCoordinates geocodes any historical plan parts that have a
// free-text address but no coordinates: plans ingested before address
// geocoding existed, so they finally plot on the map. Best-effort and
// idempotent (a part with coordinates no longer matches); a no-op without a
// configured geocoder. Runs in the background at startup. Each geocoder call
// self-paces to Geoapify's 5 req/s ceiling (the rate limiter lives in the
// Geoapify client, not here), so this loop needs no pacing of its own; we
// don't publish SSE per plan, so open clients pick the coordinates up on their
// next trip fetch.
func (a *API) BackfillPartCoordinates(ctx context.Context) {
	if a.GeoResolver == nil {
		return
	}
	planIDs, err := a.Store.PlanIDsNeedingGeocode(ctx)
	if err != nil {
		slog.Warn("geocode backfill: query failed", "err", err)
		return
	}
	// The parts' cities are left to the places sweep, which paces itself.
	r := *a.GeoResolver
	r.SkipPlaces = true
	var fixed int
	for _, planID := range planIDs {
		changed, gerr := geocode.PlanParts(ctx, a.Store, &r, planID)
		if gerr != nil {
			slog.Warn("geocode backfill: plan failed", "err", gerr, "plan", planID)
			continue
		}
		if changed {
			fixed++
		}
	}
	if fixed > 0 {
		slog.Info("geocode backfill: geocoded plan parts", "plans", fixed)
	}
}

// BackfillPartTimezones gives zone-less part ends a zone at startup. A
// zone-less flight end takes its own airport's zone as confirmed
// (geocode.ResolveFlightTZ): an unknown end keeps its instant, and a floating
// one has its wall-clock digits anchored at that airport. This replaced the
// DTO's read-time airport fallback. Any other zone-less end
// with coordinates takes their zone (geocode.ResolvePartTZ), a floating one
// being re-anchored so its wall-clock time is preserved. Best-effort and
// idempotent: once an end has a zone it is skipped. Logs a summary; never
// fatal.
func (a *API) BackfillPartTimezones(ctx context.Context) {
	parts, err := a.Store.PartsNeedingTZ(ctx)
	if err != nil {
		slog.Warn("tz backfill: query failed", "err", err)
		return
	}
	var fixed int
	for _, p := range parts {
		payload := store.UpdatePlanPartPayload{}
		view := p
		var fd *store.FlightDetail
		if p.Type == "flight" {
			// A flight part with no detail row has no airports to read; its
			// ends are left to the coordinate pass as before.
			var ferr error
			if fd, ferr = a.Store.FlightDetailFor(ctx, p.ID); ferr != nil {
				slog.Warn("tz backfill: flight detail lookup failed", "err", ferr, "part", p.ID)
				continue
			}
			view = geocode.ResolveFlightTZ(p, fd, &payload)
		}
		geocode.ResolvePartTZ(view, &payload, p.StartLat, p.StartLon, p.EndLat, p.EndLon)
		if payload.IsEmpty() {
			continue
		}
		updated, uerr := a.Store.UpdatePlanPart(ctx, p.ID, payload)
		if uerr != nil {
			continue
		}
		fixed++
		if serr := geocode.SyncFlightSchedule(ctx, a.Store, fd, payload, updated); serr != nil {
			slog.Warn("tz backfill: flight schedule sync failed", "err", serr, "part", p.ID)
		}
	}
	if fixed > 0 {
		slog.Info("tz backfill: anchored part timezones", "parts", fixed)
	}
}
