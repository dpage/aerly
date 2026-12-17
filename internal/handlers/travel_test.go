package handlers

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/dpage/aerly/internal/api"
	"github.com/dpage/aerly/internal/store"
)

// travelPlan creates a plan of the given type with one part on the trip and
// returns the plan and part ids. Coordinates are central London; every fixture
// here is synthetic.
func travelPlan(t *testing.T, e *testEnv, tripID, by int64, typ, title string, starts time.Time) (int64, int64) {
	t.Helper()
	lat, lon := 51.5072, -0.1276
	ends := starts.Add(48 * time.Hour)
	part := store.CreatePlanPartPayload{
		StartsAt: starts, EndsAt: &ends, StartLabel: title,
		StartLat: &lat, StartLon: &lon, EndLat: &lat, EndLon: &lon,
		StartTZSource: "floating", EndTZSource: "floating",
	}
	switch typ {
	case "hotel":
		part.Hotel = &store.HotelDetail{PropertyName: title}
	case "train":
		part.Train = &store.TrainDetail{}
	}
	plan, err := e.store.CreatePlan(context.Background(), store.CreatePlanPayload{
		TripID: tripID, Type: typ, Title: title, Parts: []store.CreatePlanPartPayload{part},
	}, by)
	if err != nil {
		t.Fatalf("create %s plan: %v", typ, err)
	}
	parts, err := e.store.PartsByPlan(context.Background(), plan.ID)
	if err != nil || len(parts) != 1 {
		t.Fatalf("parts of plan %d: %v (%d)", plan.ID, err, len(parts))
	}
	return plan.ID, parts[0].ID
}

func TestMyTravel(t *testing.T) {
	e := setup(t, nil, nil)
	ctx := context.Background()
	owner := e.user(t, "traveltestowner", false)
	viewer := e.user(t, "traveltestviewer", false)
	e.befriend(t, owner, viewer)
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	day := time.Date(2026, 5, 1, 15, 0, 0, 0, time.UTC)

	// Trip 1: the viewer is a passenger on one plan only.
	trip1 := newTrip(t, e, owner, "Synthetic city break")
	hotelPlan, hotelPart := travelPlan(t, e, trip1, owner, "hotel", "Test Hotel", day)
	must(e.store.AddPlanPassenger(ctx, hotelPlan, viewer))
	_, otherPart := travelPlan(t, e, trip1, owner, "hotel", "Not the viewer's hotel", day)
	// A dismissed part on the viewer's plan is left out; a cancelled one is
	// kept for the client to count.
	var dismissed, cancelled int64
	must(e.pool.QueryRow(ctx, `
		INSERT INTO plan_parts (plan_id, starts_at, dismissed_at) VALUES ($1, $2, NOW())
		RETURNING id`, hotelPlan, day.Add(time.Hour)).Scan(&dismissed))
	must(e.pool.QueryRow(ctx, `
		INSERT INTO plan_parts (plan_id, starts_at, status) VALUES ($1, $2, 'cancelled')
		RETURNING id`, hotelPlan, day.Add(2*time.Hour)).Scan(&cancelled))
	_, err := e.pool.Exec(ctx, `
		UPDATE plan_parts SET start_city = 'London', start_country = 'gb',
		    end_city = 'London', end_country = 'gb', places_resolved = true
		WHERE id = $1`, hotelPart)
	must(err)

	// Trip 2: the viewer is a passenger on the whole trip, so every plan
	// counts except one hidden from them. The trip_passengers row still
	// matches the hidden plan, so only the visibility gate keeps it out. It
	// is hidden before the viewer joins, as the app would have it, so no
	// plan_passengers row is materialised for it.
	trip2 := newTrip(t, e, owner, "Synthetic rail tour")
	hiddenPlan, hiddenPart := travelPlan(t, e, trip2, owner, "hotel", "Hidden Hotel", day)
	_, err = e.pool.Exec(ctx, `INSERT INTO plan_visibility (plan_id, mode) VALUES ($1, 'hidden_from')`, hiddenPlan)
	must(err)
	_, err = e.pool.Exec(ctx, `INSERT INTO plan_visibility_members (plan_id, user_id) VALUES ($1, $2)`, hiddenPlan, viewer)
	must(err)
	must(e.store.AddTripPassenger(ctx, trip2, viewer))
	trainPlan, trainPart := travelPlan(t, e, trip2, owner, "train", "Test Express", day.Add(24*time.Hour))
	// A plan moved in from another trip has no plan_passengers row for the
	// trip's passengers; the trip_passengers row alone must still count.
	_, err = e.pool.Exec(ctx, `DELETE FROM plan_passengers WHERE plan_id = $1`, trainPlan)
	must(err)

	// Trip 3: shared with the viewer, who is not travelling on it.
	trip3 := newTrip(t, e, owner, "Synthetic shared trip")
	must(e.store.AddTripMember(ctx, trip3, viewer, "viewer"))
	_, sharedPart := travelPlan(t, e, trip3, owner, "hotel", "Shared Hotel", day)

	// Trip 4: the viewer's own trip, booked for someone else, so they have
	// taken themselves off it as a passenger.
	trip4 := newTrip(t, e, viewer, "Organised for a friend")
	if w := e.req(t, "DELETE", "/api/trips/"+itoa(trip4)+"/passengers/"+itoa(viewer), nil, viewer); w.Code != http.StatusNoContent {
		t.Fatalf("remove self as passenger = %d %s", w.Code, w.Body.String())
	}
	_, organisedPart := travelPlan(t, e, trip4, viewer, "hotel", "Organised Hotel", day)

	w := e.req(t, "GET", "/api/me/travel", nil, viewer)
	if w.Code != http.StatusOK {
		t.Fatalf("GET /api/me/travel = %d %s", w.Code, w.Body.String())
	}
	got := decodeBody[api.TravelHistoryDTO](t, w)

	ids := map[int64]api.PlanPartDTO{}
	var order []int64
	for _, p := range got.Parts {
		ids[p.ID] = p
		order = append(order, p.ID)
	}
	for _, want := range []int64{hotelPart, cancelled, trainPart} {
		if _, ok := ids[want]; !ok {
			t.Errorf("part %d missing", want)
		}
	}
	for name, unwanted := range map[string]int64{
		"other passenger's plan": otherPart, "dismissed": dismissed, "hidden": hiddenPart,
		"shared, not travelling": sharedPart, "organised, not travelling": organisedPart,
	} {
		if _, ok := ids[unwanted]; ok {
			t.Errorf("%s part %d returned", name, unwanted)
		}
	}
	if len(got.Parts) != 3 {
		t.Fatalf("parts = %v, want 3", order)
	}
	// Ordered by start: the hotel, its cancelled part two hours later, then
	// the train the next day.
	if order[0] != hotelPart || order[1] != cancelled || order[2] != trainPart {
		t.Errorf("order = %v", order)
	}

	hotel := ids[hotelPart]
	if hotel.TripID != trip1 || hotel.Title != "Test Hotel" || hotel.Hotel == nil ||
		hotel.StartCity != "London" || hotel.StartCountry != "gb" ||
		hotel.EndCity != "London" || hotel.EndCountry != "gb" {
		t.Errorf("hotel part = %+v", hotel)
	}
	if hotel.Owner != nil || len(hotel.Passengers) != 0 {
		t.Errorf("hotel part carries people: owner=%v passengers=%v", hotel.Owner, hotel.Passengers)
	}
	if train := ids[trainPart]; train.TripID != trip2 || train.Train == nil || train.StartCity != "" {
		t.Errorf("train part = %+v", train)
	}

	if len(got.Trips) != 2 || got.Trips[0].ID != trip1 || got.Trips[0].Name != "Synthetic city break" ||
		got.Trips[1].ID != trip2 {
		t.Errorf("trips = %+v", got.Trips)
	}
}

func TestMyTravelEmpty(t *testing.T) {
	e := setup(t, nil, nil)
	viewer := e.user(t, "traveltestempty", false)
	w := e.req(t, "GET", "/api/me/travel", nil, viewer)
	if w.Code != http.StatusOK {
		t.Fatalf("code = %d", w.Code)
	}
	// Empty lists, not nulls, so the client need not guard.
	if body := w.Body.String(); body != `{"trips":[],"parts":[]}`+"\n" {
		t.Errorf("body = %q", body)
	}
	if w := e.req(t, "GET", "/api/me/travel", nil, 0); w.Code != http.StatusUnauthorized {
		t.Errorf("anonymous = %d, want 401", w.Code)
	}
}

// TestMyTravelStoreErrors drives each store failure after the parts query to
// a 500, by removing what that one query needs from a fresh database.
func TestMyTravelStoreErrors(t *testing.T) {
	for name, breakIt := range map[string]func(e *testEnv){
		"titles": func(e *testEnv) { g1dropColumn(t, e, "plans", "title") },
		"trips":  func(e *testEnv) { g1dropColumn(t, e, "trips", "country_code") },
		"detail": func(e *testEnv) { g1dropTable(t, e, "hotel_details") },
	} {
		t.Run(name, func(t *testing.T) {
			e := setup(t, nil, nil)
			viewer := e.user(t, "traveltesterr", false)
			trip := newTrip(t, e, viewer, "Synthetic trip")
			plan, _ := travelPlan(t, e, trip, viewer, "hotel", "Test Hotel", time.Date(2026, 5, 1, 15, 0, 0, 0, time.UTC))
			if err := e.store.AddPlanPassenger(context.Background(), plan, viewer); err != nil {
				t.Fatal(err)
			}
			breakIt(e)
			if w := e.req(t, "GET", "/api/me/travel", nil, viewer); w.Code != http.StatusInternalServerError {
				t.Errorf("code = %d, want 500; body=%s", w.Code, w.Body.String())
			}
		})
	}
}
