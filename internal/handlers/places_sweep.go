package handlers

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"github.com/dpage/aerly/internal/geocode"
	"golang.org/x/time/rate"
)

// placesSweepMaxFailures is how many lookups in a row may fail before the
// sweep gives up until its next run. A run of failures means Geoapify itself
// is refusing (rate limit, quota, outage), whilst a single failure may belong
// to one part alone and must not hold up the parts behind it.
const placesSweepMaxFailures = 3

// placesSweepBatch is how many unresolved parts the sweep reads at a time.
const placesSweepBatch = 200

// PlacesSweepEvery is how often the background sweep looks for parts whose
// places need resolving. Most are resolved within seconds by geocode.PlanParts
// when a plan is saved; the sweep catches the rest, chiefly flights whose
// airport coordinates arrive later from the poller.
const PlacesSweepEvery = 15 * time.Minute

// defaultPlacesLimiter paces the sweep's Geoapify requests to one a second.
// The Geoapify client's own 5 per second limiter is shared with interactive
// requests (Explore, plan geocoding), so a sweep running at that ceiling
// would leave none for people using the app.
func defaultPlacesLimiter() *rate.Limiter { return rate.NewLimiter(rate.Every(time.Second), 1) }

// pacedCities waits on a limiter before each coordinate the sweep has not
// already asked about. A repeated coordinate (the same airport or hotel on
// many parts) is answered from the Geoapify client's cache, so it costs no
// request and is not worth waiting for. The rounding matches that cache's key.
type pacedCities struct {
	cr   geocode.CityReverser
	lim  *rate.Limiter
	seen map[string]bool
}

func (p *pacedCities) ReverseCity(ctx context.Context, lat, lon float64) (string, string, bool, error) {
	key := fmt.Sprintf("%.5f,%.5f", lat, lon)
	if !p.seen[key] {
		if err := p.lim.Wait(ctx); err != nil {
			return "", "", false, err
		}
		p.seen[key] = true
	}
	return p.cr.ReverseCity(ctx, lat, lon)
}

// cityReverser returns the configured geocoder as a CityReverser, or nil when
// there is no geocoder or it cannot reverse cities.
func (a *API) cityReverser() geocode.CityReverser {
	cr, _ := a.Geocoder.(geocode.CityReverser)
	return cr
}

// SweepPartPlaces resolves the city and country of every part that has
// coordinates but no places for them yet, in batches, until none remain. A
// part whose lookup fails is skipped and left unresolved for the next run, so
// one bad part cannot block those behind it; several failures in a row stop
// the sweep, since that is usually Geoapify saying "slow down" or "quota
// exhausted", and carrying on would only collect the same answer.
func (a *API) SweepPartPlaces(ctx context.Context) {
	cr := a.cityReverser()
	if cr == nil {
		return
	}
	paced := &pacedCities{cr: cr, lim: a.placesLimiter, seen: map[string]bool{}}
	// A part whose coordinates moved during its lookup stays unresolved and
	// comes back in the next batch; tried guards against reading the same
	// batch for ever if something keeps moving them.
	tried := map[int64]bool{}
	var resolved, moved, failures int
	defer func() {
		if resolved > 0 || moved > 0 {
			slog.Info("places sweep: done", "resolved", resolved, "moved", moved)
		}
	}()
	for {
		parts, err := a.Store.PartsNeedingPlaces(ctx, placesSweepBatch)
		if err != nil {
			slog.Warn("places sweep: query failed", "err", err)
			return
		}
		progressed := false
		for _, p := range parts {
			if tried[p.ID] {
				continue
			}
			tried[p.ID] = true
			progressed = true
			ok, err := geocode.ResolvePartPlaces(ctx, a.Store, paced, p)
			if err != nil {
				failures++
				if ctx.Err() != nil || failures >= placesSweepMaxFailures {
					slog.Warn("places sweep: stopped on lookup errors", "err", err, "part", p.ID)
					return
				}
				slog.Warn("places sweep: skipped part on lookup error", "err", err, "part", p.ID)
				continue
			}
			failures = 0
			if ok {
				resolved++
			} else {
				moved++
			}
		}
		if !progressed {
			return
		}
	}
}

// RunPartPlacesSweeper sweeps once straight away and then every interval until
// ctx is done. A no-op without a geocoder that can reverse cities.
func (a *API) RunPartPlacesSweeper(ctx context.Context, every time.Duration) {
	if a.cityReverser() == nil {
		return
	}
	t := time.NewTicker(every)
	defer t.Stop()
	a.runPartPlacesSweeper(ctx, t.C)
}

// runPartPlacesSweeper is RunPartPlacesSweeper with the ticks supplied, so a
// test can drive the loop without waiting on a clock.
func (a *API) runPartPlacesSweeper(ctx context.Context, tick <-chan time.Time) {
	a.SweepPartPlaces(ctx)
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick:
			a.SweepPartPlaces(ctx)
		}
	}
}
