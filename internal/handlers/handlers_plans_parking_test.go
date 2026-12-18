package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/dpage/aerly/internal/api"
	"github.com/dpage/aerly/internal/planops"
)

// testParking is every parking field, all made up.
var testParking = map[string]any{
	"car_park":     "Test Long Stay 2",
	"operator":     "Test Parking Ltd",
	"terminal":     "T9",
	"bay":          "Zone C, bay 12",
	"entry_code":   "0000",
	"service":      "Meet and greet",
	"registration": "TE57 ABC",
}

func checkParking(t *testing.T, got *api.ParkingDetailDTO) {
	t.Helper()
	if got == nil {
		t.Fatal("parking detail missing")
	}
	want := api.ParkingDetailDTO{
		CarPark: "Test Long Stay 2", Operator: "Test Parking Ltd", Terminal: "T9",
		Bay: "Zone C, bay 12", EntryCode: "0000", Service: "Meet and greet",
		Registration: "TE57 ABC",
	}
	if *got != want {
		t.Errorf("parking = %+v, want %+v", *got, want)
	}
}

// TestCreateParkingPlanThroughHandler posts every parking field through the
// real create handler (so decode()'s DisallowUnknownFields sees them all) and
// reads the plan back through GET.
func TestCreateParkingPlanThroughHandler(t *testing.T) {
	e := setup(t, nil, nil)
	owner := e.user(t, "parkcreate", false)
	tid, pid, _ := g2makePlanOfType(t, e, owner, "parking", testParking)

	w := e.req(t, "GET", fmt.Sprintf("/api/trips/%d", tid), nil, owner)
	if w.Code != http.StatusOK {
		t.Fatalf("get trip = %d %s", w.Code, w.Body.String())
	}
	trip := decodeBody[struct {
		Plans []api.PlanDTO `json:"plans"`
	}](t, w)
	if len(trip.Plans) != 1 || trip.Plans[0].ID != pid || trip.Plans[0].Type != "parking" || len(trip.Plans[0].Parts) != 1 {
		t.Fatalf("plans = %+v", trip.Plans)
	}
	checkParking(t, trip.Plans[0].Parts[0].Parking)
}

// TestPatchParkingPartUpdatesDetail edits every parking field through the
// real PATCH handler.
func TestPatchParkingPartUpdatesDetail(t *testing.T) {
	e := setup(t, nil, nil)
	owner := e.user(t, "parkpatch", false)
	_, _, partID := g2makePlanOfType(t, e, owner, "parking", map[string]any{"car_park": "Old Name"})

	w := e.req(t, "PATCH", "/api/plan-parts/"+itoa(partID), map[string]any{"parking": testParking}, owner)
	if w.Code != http.StatusOK {
		t.Fatalf("parking edit = %d, want 200; body=%s", w.Code, w.Body.String())
	}
	got := decodeBody[api.PlanPartDTO](t, w)
	checkParking(t, got.Parking)
}

// TestPatchParkingIgnoredOnWrongPartType checks a parking edit posted against
// a hotel part writes nothing, asserting on the store rather than the
// response, which never shows parking for a hotel part either way.
func TestPatchParkingIgnoredOnWrongPartType(t *testing.T) {
	e := setup(t, nil, nil)
	owner := e.user(t, "parkwrong", false)
	_, _, hPart := g2makePlanOfType(t, e, owner, "hotel", map[string]any{"property_name": "Test Hotel"})
	w := e.req(t, "PATCH", "/api/plan-parts/"+itoa(hPart), map[string]any{"parking": testParking}, owner)
	if w.Code != http.StatusOK {
		t.Fatalf("hotel edit with parking payload = %d; body=%s", w.Code, w.Body.String())
	}
	det, err := e.store.ParkingDetailFor(context.Background(), hPart)
	if err != nil {
		t.Fatalf("ParkingDetailFor: %v", err)
	}
	if det != nil {
		t.Errorf("expected no parking_details row for hotel part %d, got %+v", hPart, det)
	}
}

// TestIngestProposeAndConfirm_Parking runs a parking booking through the real
// propose and confirm handlers, posting the proposed part's parking object
// back exactly as the web client does. Every DTO field must therefore decode
// in the create request struct, or confirm 400s.
func TestIngestProposeAndConfirm_Parking(t *testing.T) {
	e := setup(t, nil, nil)
	e.api.Extractor = &fakeIngestExtractor{plans: []planops.ExtractedPlan{{
		Type: "parking", Title: "Test Airport Parking", ConfirmationRef: "PK1",
		Parts: []planops.ExtractedPart{{
			Type: "parking", Confidence: "high",
			StartDate: "2026-09-09", StartTime: "06:00",
			EndDate: "2026-09-16", EndTime: "21:00",
			ParkingCarPark: "Test Long Stay 2", Operator: "Test Parking Ltd",
			ParkingTerminal: "T9", ParkingBay: "Zone C, bay 12", ParkingEntryCode: "0000",
			ParkingService: "Meet and greet", ParkingRegistration: "TE57 ABC",
		}},
	}}}
	owner := e.user(t, "parkingest", false)
	tid := newTrip(t, e, owner, "Trip")

	w := e.req(t, "POST", fmt.Sprintf("/api/trips/%d/ingest", tid), map[string]any{"text": "parking", "source": "paste"}, owner)
	if w.Code != http.StatusOK {
		t.Fatalf("propose = %d: %s", w.Code, w.Body.String())
	}
	res := decodeBody[api.IngestResultDTO](t, w)
	if len(res.Proposals) != 1 || len(res.Proposals[0].Parts) != 1 {
		t.Fatalf("proposals = %+v", res.Proposals)
	}
	proposed := res.Proposals[0].Parts[0]
	checkParking(t, proposed.Parking)
	if proposed.StartLabel != "Test Long Stay 2" {
		t.Errorf("start label = %q, want the car park name", proposed.StartLabel)
	}

	// Round-trip the proposed parking object through JSON, as the client does.
	raw, err := json.Marshal(proposed.Parking)
	if err != nil {
		t.Fatal(err)
	}
	var parking map[string]any
	if err := json.Unmarshal(raw, &parking); err != nil {
		t.Fatal(err)
	}
	park := time.Date(2026, 9, 9, 6, 0, 0, 0, time.UTC)
	collect := time.Date(2026, 9, 16, 21, 0, 0, 0, time.UTC)
	confirm := map[string]any{
		"plans": []map[string]any{{
			"type": "parking", "title": "Test Airport Parking", "confirmation_ref": "PK1", "source": "paste",
			"parts": []map[string]any{{
				"type": "parking", "starts_at": park, "ends_at": collect,
				"start_label":     "Test Long Stay 2",
				"parking":         parking,
				"start_tz_source": "floating",
				"end_tz_source":   "floating",
			}},
		}},
	}
	w = e.req(t, "POST", fmt.Sprintf("/api/trips/%d/ingest/confirm", tid), confirm, owner)
	if w.Code != http.StatusOK {
		t.Fatalf("confirm = %d: %s", w.Code, w.Body.String())
	}
	plans := decodeBody[[]api.PlanDTO](t, w)
	if len(plans) != 1 || plans[0].Type != "parking" || len(plans[0].Parts) != 1 {
		t.Fatalf("created plans = %+v", plans)
	}
	checkParking(t, plans[0].Parts[0].Parking)
}
