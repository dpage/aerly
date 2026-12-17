package geocode

import (
	"context"
	"log/slog"
	"strings"
	"time"

	"github.com/dpage/aerly/internal/airports"
	"github.com/dpage/aerly/internal/geotz"
	"github.com/dpage/aerly/internal/store"
	"github.com/dpage/aerly/internal/timing"
)

// PlanParts fills any missing start/end coordinates on a plan's parts from their
// addresses, then anchors any still-floating local times to the real timezone of
// their coordinates. It is best-effort: a geocode miss or a single failed update
// is skipped rather than aborting the rest. Returns whether any part changed so
// the caller can decide to republish over SSE. A nil resolver (or a resolver with
// a nil Geo) is a no-op (e.g. in tests, or when GEOAPIFY_API_KEY is unset), as is
// a nil store.
//
// This is the shared core behind the HTTP handler's geocodePlanAsync and the
// email-ingest path — both need a committed plan's addressed parts plotted on the
// map, so the logic lives here in the neutral geocode package (handlers already
// imports emailingest, so emailingest can't import handlers).
func PlanParts(ctx context.Context, st *store.Store, r *Resolver, planID int64) (bool, error) {
	if st == nil || r == nil || r.Geo == nil {
		return false, nil
	}
	parts, err := st.PartsByPlan(ctx, planID)
	if err != nil {
		return false, err
	}
	// The trip's country biases ambiguous name-only lookups (an addressless
	// airport label) to the right country. Best-effort: a miss just means no bias.
	tripCountry, _ := st.TripCountryByPlan(ctx, planID)
	// A plan owner's pinned home coordinates (when set) override geocoding of any
	// endpoint whose address matches their home address, so a "from home" plan
	// plots on the exact pinned spot instead of a fuzzy geocode.
	homeAddr, homeLat, homeLon := planOwnerHome(ctx, st, planID)
	var changed bool
	for _, p := range parts {
		payload := store.UpdatePlanPartPayload{}
		startLat, startLon := p.StartLat, p.StartLon
		endLat, endLon := p.EndLat, p.EndLon

		// Fill missing coordinates from the address, falling back to the place
		// label (e.g. "Alicante Airport", "Melia Benidorm") when there's no
		// address OR the address doesn't resolve — so a transfer's airport
		// endpoint, which often arrives as a bare name, still plots rather than
		// collapsing onto the other end. Flight parts are skipped: their labels
		// are IATA codes located via the airport table / poller, which we must
		// not pre-empt with a fuzzy name lookup.
		// A pinned endpoint carries a manual coordinate override; never geocode
		// over it, even if its coordinates were somehow cleared.
		pinned := true
		if startLat == nil && !p.StartCoordsPinned {
			startAddr := p.StartAddress
			if startAddr == "" {
				startAddr = hotelAddress(ctx, st, p)
			}
			if homeLat != nil && addressIsHome(startAddr, homeAddr) {
				payload.StartLat, payload.StartLon, payload.StartCoordsPinned = homeLat, homeLon, &pinned
				startLat, startLon = homeLat, homeLon
			} else if lat, lon, ok := r.Endpoint(ctx, p.Type, startAddr, p.StartLabel, tripCountry); ok {
				payload.StartLat, payload.StartLon = &lat, &lon
				startLat, startLon = &lat, &lon
			}
		}
		if endLat == nil && !p.EndCoordsPinned {
			if homeLat != nil && addressIsHome(p.EndAddress, homeAddr) {
				payload.EndLat, payload.EndLon, payload.EndCoordsPinned = homeLat, homeLon, &pinned
				endLat, endLon = homeLat, homeLon
			} else if lat, lon, ok := r.Endpoint(ctx, p.Type, p.EndAddress, p.EndLabel, tripCountry); ok {
				payload.EndLat, payload.EndLon = &lat, &lon
				endLat, endLon = &lat, &lon
			}
		}

		// Give zone-less ends the zone of their coordinates; a floating time
		// is re-anchored so its wall-clock is kept, an unknown one keeps its
		// instant. A flight's ends take their own airports' zones first, so
		// coordinates on one end cannot give the other end that zone.
		view := p
		var fd *store.FlightDetail
		if p.Type == "flight" {
			var ferr error
			if fd, ferr = st.FlightDetailFor(ctx, p.ID); ferr != nil {
				slog.Warn("geocode: flight detail lookup failed", "err", ferr, "part", p.ID)
				continue
			}
			placed := *p
			placed.StartLat, placed.StartLon = startLat, startLon
			placed.EndLat, placed.EndLon = endLat, endLon
			view = ResolveFlightTZ(&placed, fd, &payload)
		}
		ResolvePartTZ(view, &payload, startLat, startLon, endLat, endLon)

		if !payload.IsEmpty() {
			if updated, uerr := st.UpdatePlanPart(ctx, p.ID, payload); uerr == nil {
				changed = true
				if serr := SyncFlightSchedule(ctx, st, fd, payload, updated); serr != nil {
					slog.Warn("geocode: flight schedule sync failed", "err", serr, "part", p.ID)
				}
			}
		}
	}
	// Re-read rather than reuse parts: the updates above may have given ends
	// new coordinates, and the trigger will have cleared their places.
	if cr, ok := r.Geo.(CityReverser); ok && !r.SkipPlaces {
		resolvePlanPlaces(ctx, st, cr, planID)
	}
	return changed, nil
}

// hotelAddress returns the address held in a hotel part's details, or "" for
// any other part or when there is none. Hotels imported from calendar feeds
// before July 2026 carry their address only there, with an empty
// start_address, so this is the fallback that lets them geocode at all.
// Best-effort: a failed lookup just means no fallback.
func hotelAddress(ctx context.Context, st *store.Store, p *store.PlanPart) string {
	if p.Type != "hotel" {
		return ""
	}
	d, err := st.HotelDetailFor(ctx, p.ID)
	if err != nil || d == nil {
		return ""
	}
	return d.Address
}

// planOwnerHome returns the plan owner's normalised home address and pinned home
// coordinates, or ("", nil, nil) when the owner has no home pin. Best-effort: any
// lookup miss just means no home substitution.
func planOwnerHome(ctx context.Context, st *store.Store, planID int64) (string, *float64, *float64) {
	pl, err := st.PlanByID(ctx, planID)
	if err != nil || pl.CreatedBy == nil {
		return "", nil, nil
	}
	u, err := st.UserByID(ctx, *pl.CreatedBy)
	if err != nil || u == nil || u.HomeLat == nil || u.HomeLon == nil {
		return "", nil, nil
	}
	return normAddr(u.HomeAddress), u.HomeLat, u.HomeLon
}

// addressIsHome reports whether an endpoint address is the owner's home address.
// homeAddr must already be normalised; a blank home address never matches.
func addressIsHome(addr, homeAddr string) bool {
	return homeAddr != "" && normAddr(addr) == homeAddr
}

// normAddr normalises an address for a home match: lowercased, inner whitespace
// collapsed, and trailing spaces/punctuation trimmed.
func normAddr(s string) string {
	s = strings.ToLower(s)
	s = strings.Join(strings.Fields(s), " ")
	return strings.TrimRight(s, " .,")
}

// Resolver turns an endpoint's address and label into coordinates. It holds all
// the judgement: the provider ranks, the resolver decides.
type Resolver struct {
	Geo           Geocoder
	Rerank        Reranker // optional; nil disables re-ranking
	MinConfidence float64
	Margin        float64
	// SkipPlaces leaves the parts' cities and countries to the background
	// sweep. Bulk paths (imports, the coordinate backfill) set it so the
	// reverse lookups neither spend their time limit nor compete with the
	// forward geocoding for Geoapify's rate limit.
	SkipPlaces bool
}

// Endpoint resolves a single plan-part endpoint to coordinates, most reliable
// signal first:
//
//  1. an IATA airport code in the label via the airport table (non-flight only)
//     (deterministic, offline, and better than any geocoder for this case);
//  2. the full postal address (normalised to one line), NOT country-filtered:
//     the address names its own country, and a hard country filter would zero
//     out an endpoint legitimately outside the trip's country (e.g. a
//     home-to-airport transfer starting abroad);
//  3. the place/property name + the address's country tail (non-flight only):
//     never the bare name, so a generic name ("Hilton") can't resolve on the
//     wrong continent; skipped when there's no label, no country tail, or the
//     label is a generic personal one ("Home") that names no place;
//  4. an airport-like label ("… Airport"/"… Terminal") via the geocoder, bare,
//     constrained to tripCountry so an ambiguous name ("Sal Airport") can't
//     resolve on the wrong continent;
//  5. for an addressless train or ground endpoint, the station itself and
//     then its city (see stationQueries), so a station name still gets a zone.
//
// Each geocoder query returns a ranked candidate list which Choose accepts only
// on a confident, clear leader. An ambiguous list goes to the re-ranker when one
// is configured, and otherwise yields nothing. Returning no coordinates is always
// an acceptable outcome: an unplotted part is a small annoyance, a part plotted
// in the wrong country is a real problem.
//
// Flight parts never use the label. ok=false when nothing resolved.
func (r *Resolver) Endpoint(ctx context.Context, partType, address, label, tripCountry string) (float64, float64, bool) {
	if partType != "flight" {
		if code := airports.CodeIn(label); code != "" {
			if lat, lon, ok := airports.Lookup(code); ok {
				return lat, lon, true
			}
		}
	}
	addr := normalizeAddress(address)
	if addr != "" {
		// NOT country-filtered, deliberately. A full postal address names its own
		// country, and Geoapify's countrycode filter is a hard exclusion rather than
		// a soft bias: filtering by the trip's country would return zero candidates
		// for any endpoint legitimately outside it, such as a home-to-airport
		// transfer starting in gb on a trip to pt.
		if lat, lon, ok := r.resolve(ctx, Query{Text: addr}); ok {
			return lat, lon, true
		}
	}
	if partType != "flight" && strings.TrimSpace(label) != "" && !isGenericLabel(label) {
		if country := countryFromAddress(addr); country != "" {
			if lat, lon, ok := r.resolve(ctx, Query{Text: label + ", " + country, Type: "amenity"}); ok {
				return lat, lon, true
			}
		}
	}
	if partType != "flight" && isAirportLabel(label) {
		if lat, lon, ok := r.resolve(ctx, Query{Text: label, CountryCode: tripCountry}); ok {
			return lat, lon, true
		}
	}
	for _, q := range stationQueries(partType, addr, label, tripCountry) {
		if lat, lon, ok := r.resolve(ctx, q); ok {
			return lat, lon, true
		}
	}
	return 0, 0, false
}

// stationQueries are the lookups for an addressless train or ground endpoint:
// a train's label as is ("Wien Hbf"), since it names a station, then the city
// Geoapify finds in the whole label ("Central Bus Station Nivy, Bratislava" →
// Bratislava). A ground label may be a private pickup point, so only its city
// is looked up. A label in one piece names no city apart from the place
// ("Hilton"), so it gets no city lookup. Both lean towards the trip's country
// without excluding others.
func stationQueries(partType, addr, label, tripCountry string) []Query {
	label = strings.TrimSpace(label)
	if (partType != "train" && partType != "ground") || addr != "" ||
		isGenericLabel(label) || isAirportLabel(label) {
		return nil
	}
	var qs []Query
	if partType == "train" {
		qs = append(qs, Query{Text: label, BiasCountry: tripCountry})
	}
	if hasPlaceSeparator(label) {
		qs = append(qs, Query{Text: label, Type: "city", BiasCountry: tripCountry})
	}
	return qs
}

// hasPlaceSeparator reports whether a label joins two names, as in
// "Bratislava, hl.st.", "Bratislava - Nivy" or "Nivy (Bratislava)".
func hasPlaceSeparator(label string) bool {
	return strings.ContainsAny(label, ",(") ||
		strings.Contains(label, " - ") || strings.Contains(label, " – ")
}

// Suggest resolves free text to a single candidate for user confirmation.
// Unlike Endpoint it returns the Candidate itself, not bare coordinates,
// because the user is about to be shown what we found and asked whether it is
// right (e.g. a Google Maps link that names a place but carries no
// coordinates). It applies the same confidence policy as Endpoint, re-ranking
// an ambiguous list when a re-ranker is configured. ok=false means nothing
// cleared the policy; the caller must not plot a pin. A nil receiver or a nil
// Geo (GEOAPIFY_API_KEY unset, a supported production state) is a no-op
// rather than a panic.
func (r *Resolver) Suggest(ctx context.Context, text string) (Candidate, bool) {
	if r == nil || r.Geo == nil {
		return Candidate{}, false
	}
	cands, err := r.Geo.Candidates(ctx, Query{Text: text})
	if err != nil {
		// Deliberately not logging text: this runs on user-typed and pasted
		// addresses, and a Warn is enabled in production, so echoing it here
		// would put someone's home or hotel address straight into the log
		// file. The length is enough to tell a genuine failure from a fluke.
		slog.Warn("suggest lookup failed", "text_len", len(text), "err", err)
		return Candidate{}, false
	}
	d := Choose(cands, r.MinConfidence, r.Margin)
	if d.Outcome == OutcomeAccept {
		return d.Best, true
	}
	if d.Outcome == OutcomeAmbiguous && r.Rerank != nil {
		// Match resolve's contract: a pick is only trusted when err == nil.
		// LLMReranker never returns ok=true alongside a non-nil error, but
		// Reranker is an exported interface and another implementation
		// might, so both callers must reject that combination the same way.
		if idx, ok, err := r.Rerank.Pick(ctx, text, d.Ranked); err == nil && ok {
			return d.Ranked[idx], true
		}
	}
	return Candidate{}, false
}

// resolve runs one query and applies the confidence policy, re-ranking only when
// the outcome is genuinely ambiguous so the LLM stays off the happy path (this
// runs once per plan-part endpoint in a backfill loop).
func (r *Resolver) resolve(ctx context.Context, q Query) (float64, float64, bool) {
	if r.Geo == nil {
		return 0, 0, false
	}
	cands, err := r.Geo.Candidates(ctx, q)
	if err != nil {
		// A failed lookup is not a miss: log it and plot nothing rather than
		// letting a 429 masquerade as "this address doesn't exist". q.Text is
		// deliberately absent: this runs inside BackfillPartCoordinates, a
		// startup sweep over every stored plan-part address, so a Geoapify
		// outage or an exhausted quota (a normal, expected state, not a rare
		// one) would otherwise write every traveller's address into the logs.
		// The length is enough to diagnose the failure without the PII.
		slog.Warn("geocode lookup failed", "query_len", len(q.Text), "err", err)
		return 0, 0, false
	}
	d := Choose(cands, r.MinConfidence, r.Margin)
	switch d.Outcome {
	case OutcomeAccept:
		return d.Best.Lat, d.Best.Lon, true
	case OutcomeNone:
		return 0, 0, false
	}
	if r.Rerank == nil {
		return 0, 0, false
	}
	idx, ok, err := r.Rerank.Pick(ctx, q.Text, d.Ranked)
	if err != nil || !ok {
		return 0, 0, false
	}
	return d.Ranked[idx].Lat, d.Ranked[idx].Lon, true
}

// isGenericLabel reports whether a label is a personal or relative place name
// that names no geocodable location on its own — "Home", "Work", "Office" and
// the like. Such a label must never be sent to the geocoder qualified only by a
// country, or it collides with unrelated venues that share the word (e.g.
// "Home, United Kingdom" resolves to the HOME arts centre in Manchester, not to
// a traveller's actual home).
func isGenericLabel(label string) bool {
	switch strings.ToLower(strings.TrimSpace(label)) {
	case "home", "my home", "my house", "house", "work", "my work",
		"office", "the office", "my place", "my flat", "my apartment":
		return true
	}
	return false
}

// normalizeAddress collapses a multi-line address into a single comma-separated
// line (the geocoder matches that far better than embedded newlines).
func normalizeAddress(s string) string {
	var parts []string
	for _, line := range strings.Split(s, "\n") {
		if l := strings.TrimSpace(line); l != "" {
			parts = append(parts, l)
		}
	}
	return strings.Join(parts, ", ")
}

// countryFromAddress returns the trimmed last comma-separated segment of an
// address to qualify a name lookup, or "" when the address has no distinct tail
// (fewer than two segments). Pass a normalized address (newlines already
// collapsed to commas).
func countryFromAddress(address string) string {
	segs := strings.Split(address, ",")
	if len(segs) < 2 {
		return ""
	}
	return strings.TrimSpace(segs[len(segs)-1])
}

// isAirportLabel reports whether a place label clearly denotes an airport (so
// geocoding the bare name is safe). Conservative on purpose — only "airport" /
// "terminal" — to avoid mis-placing ambiguous names.
//
// It additionally requires an identifying place token beyond the generic
// keyword and a terminal designator: a bare "Terminal 3" (or "T3", "Airport")
// names no airport, so geocoding it picks an arbitrary global match — that's
// how a UK transfer once ended up at Jakarta's Soekarno-Hatta Terminal 3.
func isAirportLabel(label string) bool {
	l := strings.ToLower(label)
	if !strings.Contains(l, "airport") && !strings.Contains(l, "terminal") {
		return false
	}
	for _, tok := range strings.FieldsFunc(l, func(r rune) bool {
		return !((r >= 'a' && r <= 'z') || (r >= '0' && r <= '9'))
	}) {
		if !isGenericAirportToken(tok) {
			return true
		}
	}
	return false
}

// isGenericAirportToken reports whether tok carries no location signal on its
// own: the "airport"/"terminal" keywords, or a bare terminal designator such as
// "3", a single letter ("a"), or a "t"-prefixed number ("t5").
func isGenericAirportToken(tok string) bool {
	switch tok {
	case "", "airport", "terminal":
		return true
	}
	if isAllDigits(tok) || len(tok) == 1 {
		return true
	}
	return tok[0] == 't' && isAllDigits(tok[1:])
}

// isAllDigits reports whether s is non-empty and every rune is an ASCII digit.
func isAllDigits(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

// ResolvePartTZ gives a zone-less part end the zone of its coordinates. Only
// an end whose source is floating or unknown is touched, and it becomes
// confirmed (the zone comes from the item's own place). A floating end's UTC
// digits are local wall-clock time, so its instant is re-anchored in the new
// zone; an unknown end is already a true instant and keeps it. A hotel's
// checkout (no end coordinates of its own) inherits the start's zone. Does
// nothing for an end with no usable coordinate.
func ResolvePartTZ(
	p *store.PlanPart,
	payload *store.UpdatePlanPartPayload,
	startLat, startLon, endLat, endLon *float64,
) {
	// The part's primary tz: from the start coordinate, else the end.
	primary := ""
	if startLat != nil && startLon != nil {
		if tz, ok := geotz.Lookup(*startLat, *startLon); ok {
			primary = tz
		}
	} else if endLat != nil && endLon != nil {
		if tz, ok := geotz.Lookup(*endLat, *endLon); ok {
			primary = tz
		}
	}

	if zoneless(p.StartTZSource) && primary != "" {
		tz, src := primary, string(timing.Confirmed)
		payload.StartTZ, payload.StartTZSource = &tz, &src
		if p.StartTZSource == string(timing.Floating) {
			if s, ok := timing.Anchor(p.StartsAt, tz); ok {
				payload.StartsAt = &s
			}
		}
	}

	if zoneless(p.EndTZSource) && p.EndsAt != nil {
		etz := primary
		if endLat != nil && endLon != nil {
			if tz, ok := geotz.Lookup(*endLat, *endLon); ok {
				etz = tz
			}
		}
		if etz != "" {
			src := string(timing.Confirmed)
			payload.EndTZ, payload.EndTZSource = &etz, &src
			if p.EndTZSource == string(timing.Floating) {
				if e, ok := timing.Anchor(*p.EndsAt, etz); ok {
					payload.EndsAt = &e
				}
			}
		}
	}
}

// ResolveFlightTZ gives each zone-less flight end its own airport's zone,
// confirmed. The airport table comes first and the end's own coordinates
// second (timing.AirportZone), so a flight with no coordinates is still
// filled. An unknown end is already a true instant, so it keeps it and the
// zone only labels it. A floating end's UTC digits are wall-clock time at
// that airport, so they are re-anchored in its zone (the spec's re-anchoring
// of floating times), as anchorFlightEnd in the handlers does when a flight
// is created or edited. An end whose airport cannot be placed keeps its
// source. A floating arrival equal to the departure is the stored form of "no
// arrival known" and takes the departure's anchoring, so it keeps that shape.
//
// It returns the part as ResolvePartTZ should then see it: every zone-less
// end is marked settled, filled or not, so the coordinate pass cannot give a
// flight's arrival its departure's zone (a flight's two ends are different
// places, often in different zones). A nil detail returns the part unchanged.
func ResolveFlightTZ(p *store.PlanPart, fd *store.FlightDetail, payload *store.UpdatePlanPartPayload) *store.PlanPart {
	if fd == nil {
		return p
	}
	settled := string(timing.Confirmed)
	view := *p
	var startTZ string
	var startAt *time.Time
	startOK := false
	if zoneless(p.StartTZSource) {
		startTZ, startAt, startOK = flightEndZone(p.StartsAt, p.StartTZSource, fd.OriginIATA, p.StartLat, p.StartLon)
		if startOK {
			payload.StartTZ, payload.StartTZSource, payload.StartsAt = &startTZ, &settled, startAt
		}
		view.StartTZSource = settled
	}
	if zoneless(p.EndTZSource) && p.EndsAt != nil {
		var tz string
		var at *time.Time
		var ok bool
		if p.EndTZSource == string(timing.Floating) && p.EndsAt.Equal(p.StartsAt) {
			tz, ok = startTZ, startOK && startAt != nil
			if ok {
				e := *startAt
				at = &e
			}
		} else {
			tz, at, ok = flightEndZone(*p.EndsAt, p.EndTZSource, fd.DestIATA, p.EndLat, p.EndLon)
		}
		if ok {
			payload.EndTZ, payload.EndTZSource, payload.EndsAt = &tz, &settled, at
		}
		view.EndTZSource = settled
	}
	return &view
}

// flightEndZone finds a zone-less flight end's airport zone. For a floating
// end it also returns the digits re-anchored in that zone; an unknown end's
// instant is returned as nil, since it must not move. ok is false when the
// airport cannot be placed.
func flightEndZone(at time.Time, src, iata string, lat, lon *float64) (string, *time.Time, bool) {
	tz, ok := timing.AirportZone(iata, lat, lon)
	if !ok {
		return "", nil, false
	}
	if src != string(timing.Floating) {
		return tz, nil, true
	}
	anchored, ok := timing.Anchor(at, tz)
	if !ok {
		return "", nil, false
	}
	return tz, &anchored, true
}

// SyncFlightSchedule brings an unresolved flight's scheduled_out and
// scheduled_in into line with its part after ResolveFlightTZ re-anchored a
// floating end. The poller and alerts read the schedule as true instants, so
// leaving the old wall-clock digits there would show the flight an offset
// away from its part. updated is the part as written. The arrival is the
// part's own when it is not before the departure, else the old block time
// is carried across, as the flight edit's schedule sync does. A provider
// resolved flight is left alone, since its schedule is the delay baseline.
func SyncFlightSchedule(ctx context.Context, st *store.Store, fd *store.FlightDetail,
	payload store.UpdatePlanPartPayload, updated *store.PlanPart) error {
	if fd == nil || fd.Resolved || updated == nil || (payload.StartsAt == nil && payload.EndsAt == nil) {
		return nil
	}
	out := updated.StartsAt
	in := out.Add(fd.ScheduledIn.Sub(fd.ScheduledOut))
	if updated.EndsAt != nil && !updated.EndsAt.Before(out) {
		in = *updated.EndsAt
	}
	if out.Equal(fd.ScheduledOut) && in.Equal(fd.ScheduledIn) {
		return nil
	}
	return st.SyncFlightDetailSchedule(ctx, updated.ID, out, in)
}

// zoneless reports whether a part end's source means it has no zone yet.
func zoneless(src string) bool {
	return src == string(timing.Floating) || src == string(timing.Unknown)
}
