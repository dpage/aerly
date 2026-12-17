package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"

	"github.com/dpage/aerly/internal/api"
)

func tripNoCheckedBags(t *testing.T, e *testEnv, tripID, viewer int64) bool {
	t.Helper()
	w := e.req(t, "GET", fmt.Sprintf("/api/trips/%d", tripID), nil, viewer)
	if w.Code != http.StatusOK {
		t.Fatalf("get trip = %d %s", w.Code, w.Body.String())
	}
	var body api.TripDTO
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode trip: %v", err)
	}
	return body.NoCheckedBags
}

func TestTripNoCheckedBags_RoundTrip(t *testing.T) {
	e := setup(t, nil, nil)
	owner := e.user(t, "owner", false)
	tid := newTrip(t, e, owner, "Trip")
	url := fmt.Sprintf("/api/trips/%d/no-checked-bags", tid)

	if tripNoCheckedBags(t, e, tid, owner) {
		t.Fatal("default no_checked_bags = true, want false")
	}
	if w := e.req(t, "PUT", url, nil, owner); w.Code != http.StatusNoContent {
		t.Fatalf("PUT = %d %s", w.Code, w.Body.String())
	}
	if !tripNoCheckedBags(t, e, tid, owner) {
		t.Fatal("after PUT no_checked_bags = false, want true")
	}
	if w := e.req(t, "DELETE", url, nil, owner); w.Code != http.StatusNoContent {
		t.Fatalf("DELETE = %d %s", w.Code, w.Body.String())
	}
	if tripNoCheckedBags(t, e, tid, owner) {
		t.Fatal("after DELETE no_checked_bags = true, want false")
	}
}

// Bad IDs, a trip the caller cannot see, and store and visibility failures.
func TestTripNoCheckedBags_Errors(t *testing.T) {
	e := setup(t, nil, nil)
	owner := e.user(t, "nbowner", false)
	stranger := e.user(t, "nbstranger", false)
	tid := newTrip(t, e, owner, "Trip")
	url := "/api/trips/" + itoa(tid) + "/no-checked-bags"

	for _, m := range []string{"PUT", "DELETE"} {
		if w := e.req(t, m, "/api/trips/abc/no-checked-bags", nil, owner); w.Code != http.StatusBadRequest {
			t.Errorf("%s bad id = %d, want 400", m, w.Code)
		}
	}
	if w := e.req(t, "PUT", url, nil, stranger); w.Code != http.StatusNotFound {
		t.Errorf("stranger PUT = %d, want 404", w.Code)
	}

	g1dropTable(t, e, "trip_no_checked_bags")
	for _, m := range []string{"PUT", "DELETE"} {
		if w := e.req(t, m, url, nil, owner); w.Code != http.StatusInternalServerError {
			t.Errorf("%s store err = %d, want 500; body=%s", m, w.Code, w.Body.String())
		}
	}
	// The trip DTO reads the flag too, so its failure fails the trip read.
	if w := e.req(t, "GET", "/api/trips/"+itoa(tid), nil, owner); w.Code != http.StatusInternalServerError {
		t.Errorf("tripDTO no-checked-bags err = %d, want 500; body=%s", w.Code, w.Body.String())
	}
	// CanViewTrip uses plan_visibility for a non-owner.
	g1dropTable(t, e, "plan_visibility")
	if w := e.req(t, "PUT", url, nil, stranger); w.Code != http.StatusInternalServerError {
		t.Errorf("canView err = %d, want 500; body=%s", w.Code, w.Body.String())
	}
}
