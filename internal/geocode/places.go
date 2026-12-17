package geocode

import (
	"context"
	"log/slog"

	"github.com/dpage/aerly/internal/store"
)

// ResolvePartPlaces looks up the city and country of each end of a part that
// has coordinates and records them. An end without coordinates, or with
// impossible ones, stays blank,
// and when both ends sit on the same spot (a hotel, a meal) the start's
// answer is reused rather than asking twice. Any lookup error is returned
// without writing anything, so the part stays unresolved and is tried again
// later; a rate limit must not be recorded as "nowhere". Returns whether the
// places were written, which is false when the part's coordinates moved
// while the lookup was in flight (the next sweep picks it up again).
func ResolvePartPlaces(ctx context.Context, st *store.Store, cr CityReverser, p *store.PlanPart) (bool, error) {
	in := store.PartPlaces{
		StartLat: p.StartLat, StartLon: p.StartLon,
		EndLat: p.EndLat, EndLon: p.EndLon,
	}
	if onEarth(p.StartLat, p.StartLon) {
		city, country, _, err := cr.ReverseCity(ctx, *p.StartLat, *p.StartLon)
		if err != nil {
			return false, err
		}
		in.StartCity, in.StartCountry = city, country
	}
	if onEarth(p.EndLat, p.EndLon) {
		if onEarth(p.StartLat, p.StartLon) && *p.EndLat == *p.StartLat && *p.EndLon == *p.StartLon {
			in.EndCity, in.EndCountry = in.StartCity, in.StartCountry
		} else {
			city, country, _, err := cr.ReverseCity(ctx, *p.EndLat, *p.EndLon)
			if err != nil {
				return false, err
			}
			in.EndCity, in.EndCountry = city, country
		}
	}
	return st.SetPartPlaces(ctx, p.ID, in)
}

// onEarth reports whether a coordinate is present and in range. Part
// coordinates are not range-checked when saved, and asking Geoapify about an
// impossible one only earns an error every time, so such an end is left blank.
func onEarth(lat, lon *float64) bool {
	return lat != nil && lon != nil &&
		*lat >= -90 && *lat <= 90 && *lon >= -180 && *lon <= 180
}

// resolvePlanPlaces resolves the places of a plan's parts that need them, so
// a newly created or edited plan shows up in travel history without waiting
// for the background sweep. Best-effort: failures are logged and left for the
// sweep, which retries anything still unresolved.
func resolvePlanPlaces(ctx context.Context, st *store.Store, cr CityReverser, planID int64) {
	parts, err := st.PartsByPlan(ctx, planID)
	if err != nil {
		slog.Warn("geocode: re-reading parts for places failed", "err", err, "plan", planID)
		return
	}
	for _, p := range parts {
		if p.PlacesResolved || p.DismissedAt != nil || (p.StartLat == nil && p.EndLat == nil) {
			continue
		}
		if _, err := ResolvePartPlaces(ctx, st, cr, p); err != nil {
			slog.Warn("geocode: resolving places failed", "err", err, "part", p.ID)
			return
		}
	}
}
