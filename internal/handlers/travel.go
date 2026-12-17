package handlers

import (
	"net/http"

	"github.com/dpage/aerly/internal/api"
	"github.com/dpage/aerly/internal/auth"
)

// getMyTravel backs GET /api/me/travel, the travel history page's only data:
// every part the viewer travelled on, across all time, with its type detail,
// title and places, and the trips they belong to. The page works out every
// figure itself, so it can refilter by period and place without asking again.
// Flight positions and the plan's owner and passengers are left off: the page
// does not use them, and over a lifetime of trips they would dwarf the rest.
func (a *API) getMyTravel(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	u := auth.UserFrom(ctx)
	parts, err := a.Store.MyTravelParts(ctx, u.ID)
	if err != nil {
		handleStoreErr(w, err)
		return
	}

	planIDs := make([]int64, 0, len(parts))
	tripIDs := make([]int64, 0)
	seenPlan, seenTrip := map[int64]bool{}, map[int64]bool{}
	for _, p := range parts {
		if !seenPlan[p.PlanID] {
			seenPlan[p.PlanID] = true
			planIDs = append(planIDs, p.PlanID)
		}
		if !seenTrip[p.TripID] {
			seenTrip[p.TripID] = true
			tripIDs = append(tripIDs, p.TripID)
		}
	}
	titles, err := a.Store.TitlesByPlan(ctx, planIDs)
	if err != nil {
		handleStoreErr(w, err)
		return
	}
	trips, err := a.Store.TravelTrips(ctx, tripIDs)
	if err != nil {
		handleStoreErr(w, err)
		return
	}

	out := api.TravelHistoryDTO{
		Trips: make([]api.TravelTripDTO, 0, len(trips)),
		Parts: make([]api.PlanPartDTO, 0, len(parts)),
	}
	for _, t := range trips {
		out.Trips = append(out.Trips, api.TravelTripDTO{ID: t.ID, Name: t.Name, CountryCode: t.CountryCode})
	}
	// One query per plan type rather than one per part: a lifetime of
	// travel runs to hundreds of parts.
	details, err := a.Store.PartDetailsFor(ctx, parts)
	if err != nil {
		handleStoreErr(w, err)
		return
	}
	for _, p := range parts {
		// No trip flights are passed, so a hotel keeps its stated check-in
		// and check-out rather than times nudged around a flight: nights are
		// counted by date, which the nudge never changes.
		dto := partDTOFromDetail(p, details[p.ID], nil, nil, nil)
		dto.Title = titles[p.PlanID]
		out.Parts = append(out.Parts, dto)
	}
	writeJSON(w, http.StatusOK, out)
}
