package handlers

import (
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
// destination and nothing is plotted there. origin is the trip's home country,
// for the destination-repair heuristic.
type awayResult struct {
	code     string // winning country, lowercase ISO 3166-1 alpha-2
	coord    [2]float64
	hasCoord bool
	origin   string // the first journey's departure country
	// returned is set when the trip came back into the origin country and
	// stayed, so a destination there may well be right.
	returned bool
}

// tripAway decides which country a trip goes to, from its plan parts'
// reverse-geocoded endpoints and how long it spends in each country (see
// tripStays). In order of preference:
//
//  1. The heaviest country other than the origin that the trip stays in for at
//     least minAwayStay. The origin is passed over even when it is heavier, so
//     a trip that starts with days at home, or passes back through home
//     between two visits, still flies the away flag.
//  2. The country of the trip's stated destination. By now every other country
//     was only passed through, so what the traveller says beats a layover.
//  3. The origin, when the trip left it, came back and stayed: a destination in
//     the home country reached by changing planes abroad.
//  4. The heaviest country other than the origin (a day trip, or a flight out
//     with nothing recorded after it), then the origin itself.
//
// ok is false when nothing is plotted, or when the stated destination was needed
// but couldn't be looked up: guessing without it could store a layover for good.
func (a *API) tripAway(ctx context.Context, t *store.Trip) (awayResult, bool) {
	if a.Geocoder == nil {
		return awayResult{}, false
	}
	dwells, err := a.Store.TripPartDwells(ctx, t.ID)
	if err != nil || len(dwells) == 0 {
		return awayResult{}, false
	}
	s := a.tripStays(ctx, dwells)
	if len(s.order) == 0 {
		return awayResult{}, false
	}
	returned := s.returnStay >= minAwayStay.Seconds()
	result := func(code string) (awayResult, bool) {
		coord, plotted := s.repCoord[code]
		return awayResult{code: code, coord: coord, hasCoord: plotted, origin: s.origin, returned: returned}, true
	}
	if code := s.heaviestAway(minAwayStay.Seconds()); code != "" {
		return result(code)
	}
	code, ok, err := a.statedCountry(ctx, t)
	if err != nil {
		return awayResult{}, false
	}
	if ok {
		return result(code)
	}
	if returned {
		return awayResult{code: s.origin, coord: s.returnCoord, hasCoord: true, origin: s.origin, returned: true}, true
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
// markers degrades to a simple majority; ties go to the earliest part.
//
// stay is the longest unbroken time in the country: one part wholly inside it,
// or the time between the journey that arrives there and the one that leaves.
// The latter covers a hotel that was never plotted, and tells a destination
// from a layover, which the weights of the flights alone can't.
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
	var legs []countryLeg
	for _, d := range dwells {
		w := max(d.Seconds, 1)
		codes := make([]string, len(d.Coords))
		for i, c := range d.Coords {
			code, ok, err := a.Geocoder.ReverseCountry(ctx, c[0], c[1])
			if err != nil || !ok || code == "" {
				continue
			}
			codes[i] = code
			if s.weight[code] == 0 {
				s.order = append(s.order, code)
			}
			s.weight[code] += w
			// Keep a coordinate from each country's longest single part, so a
			// reverse-geocoded label names where time was actually spent
			// rather than a fly-through.
			if w > longest[code] {
				longest[code], s.repCoord[code] = w, c
			}
		}
		// The part was spent in one country unless its ends say otherwise, or
		// it is a journey with an end missing, which could be anywhere.
		halfJourney := isJourney(d.PlanType) && len(d.Coords) < 2
		if first := codes[0]; !halfJourney && first != "" && first == codes[len(codes)-1] {
			s.stay[first] = max(s.stay[first], d.Seconds)
		}
		if len(d.Coords) == 2 && d.Coords[0] != d.Coords[1] {
			legs = append(legs, countryLeg{from: codes[0], to: codes[1], arrival: d.Coords[1], dwell: d})
		}
	}
	// The origin is where the first journey departs from, NOT merely the
	// earliest plotted endpoint: a hotel's nominal check-in time can sort ahead
	// of the outbound flight, which would make the destination look like home.
	// A trip with no journey (a lone hotel) falls back to that endpoint.
	for _, l := range legs {
		if l.from != "" {
			s.origin = l.from
			break
		}
	}
	if s.origin == "" && len(s.order) > 0 {
		s.origin = s.order[0]
	}
	s.addVisits(legs)
	return s
}

// isJourney reports whether a plan type moves the traveller from place to place.
func isJourney(planType string) bool {
	return planType == "flight" || planType == "train" || planType == "ground"
}

// countryLeg is a part that moves between two distinct points. from and to are
// their countries, "" when unknown.
type countryLeg struct {
	from, to string
	arrival  [2]float64
	dwell    store.TripPartDwell
}

// addVisits works out the time spent in each country from the journeys either
// side of it: a visit starts when a journey crosses into a country and lasts
// until a journey leaves it, or the last local journey ends, however much local
// travel comes between. The legs must be in chronological order. A visit nothing departs
// from has no known length and is left out.
func (s *tripStays) addVisits(legs []countryLeg) {
	var in string // the country being visited, "" when not known
	var since time.Time
	var entry [2]float64
	for _, l := range legs {
		if in != "" && l.from == in {
			until := l.dwell.StartsAt
			if l.to == in && l.dwell.EndsAt != nil {
				until = *l.dwell.EndsAt // local travel is part of the visit
			}
			length := until.Sub(since).Seconds()
			s.stay[in] = max(s.stay[in], length)
			s.weight[in] = max(s.weight[in], length)
			if in == s.origin && length > s.returnStay {
				s.returnStay, s.returnCoord = length, entry
			}
		}
		if l.to == l.from && l.to == in {
			continue // local travel, so the visit goes on
		}
		in = ""
		if l.to != l.from {
			in, entry, since = l.to, l.arrival, l.dwell.StartsAt
			if l.dwell.EndsAt != nil {
				since = *l.dwell.EndsAt
			}
		}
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

// deriveTripCountry picks a trip's flag country from where its plans take it
// (see tripAway), or from the stated destination when nothing's plotted. ok is
// false when nothing resolved (caller stores the "zz" sentinel so it isn't
// re-queried forever), and err means the lookup failed, so the caller leaves
// the flag as it is to be tried again.
func (a *API) deriveTripCountry(ctx context.Context, t *store.Trip) (string, bool, error) {
	if away, ok := a.tripAway(ctx, t); ok {
		return away.code, true, nil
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
	away, ok := a.tripAway(ctx, t)
	if !ok || !away.hasCoord {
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
// overwritten freely. The destination is user-editable, so it's only rewritten
// in the one unambiguous bug case: the stored destination resolves to the trip's
// own origin country (e.g. "Greater London" on a London→Dublin→London trip)
// while the away end places the trip elsewhere. A correct or hand-edited
// destination is left untouched. Best-effort, paced by the geocoder; a no-op
// without one. Runs at startup after coordinates, countries and destinations are
// backfilled, so the dwell data is complete.
func (a *API) ReconcileTripPlaces(ctx context.Context) {
	if a.Geocoder == nil {
		return
	}
	trips, err := a.Store.TripsNeedingPlaceReconcile(ctx)
	if err != nil {
		slog.Warn("place reconcile: query failed", "err", err)
		return
	}
	var flags, dests int
	for _, t := range trips {
		away, ok := a.tripAway(ctx, t)
		if !ok {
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
		// Repair only an origin-biased destination: it resolves to the origin
		// country while the trip clearly goes elsewhere, and doesn't come back
		// to stay.
		if dest := strings.TrimSpace(t.Destination); dest != "" && away.origin != "" && away.code != away.origin && !away.returned {
			if cur, ok, err := a.Geocoder.GeocodeCountry(ctx, dest); err == nil && ok && cur == away.origin {
				if place, _, ok, err := a.Geocoder.ReversePlace(ctx, away.coord[0], away.coord[1]); err == nil && ok && place != "" && place != dest {
					if err := a.Store.OverwriteTripDestination(ctx, t.ID, place); err == nil {
						t.Destination = place
						dests++
						changed = true
					}
				}
			}
		}
		if err := a.Store.MarkTripPlaceReconciled(ctx, t.ID); err != nil {
			slog.Warn("place reconcile: mark failed", "err", err, "trip", t.ID)
		}
		if changed {
			a.publishTripUpdated(ctx, t.ID)
		}
	}
	if flags > 0 || dests > 0 {
		slog.Info("place reconcile: corrected trips", "flags", flags, "destinations", dests)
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
