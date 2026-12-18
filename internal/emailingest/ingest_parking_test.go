package emailingest_test

import (
	"context"
	"testing"
	"time"

	"github.com/dpage/aerly/internal/store"
)

// TestIngest_PlanCapture_ParkingSatelliteSurvives runs a parking booking
// through the automated email pipeline (maildir, extract, propose,
// auto-confirm) and reads the persisted parking_details row back, so a copy
// list in the confirm hop that forgets Parking fails here.
func TestIngest_PlanCapture_ParkingSatelliteSurvives(t *testing.T) {
	llmResp := `{"plans":[{"type":"parking","title":"Test Airport Parking","confirmation_ref":"PK1","parts":[
		{"type":"parking","confidence":"high",
		 "start_date":"2026-09-09","start_time":"06:00","end_date":"2026-09-16","end_time":"21:00",
		 "parking":{"car_park":"Test Long Stay","service":"Self-park","registration":"TE57 ABC"}}
	]}]}`
	h := newHarness(t, llmResp, nil, false)
	ctx := context.Background()
	u, _ := h.store.InviteUser(ctx, store.InvitePayload{Username: "testuser"})
	if err := h.store.UpsertVerifiedEmail(ctx, u.ID, "alice@example.com"); err != nil {
		t.Fatal(err)
	}

	writeMessage(t, h.maildir, "41", goodMessage)
	if state := h.runUntilProcessed(t, "41", 5*time.Second); state != "removed" {
		t.Fatalf("expected removed, got %s", state)
	}

	trips, err := h.store.ListTrips(ctx, u.ID)
	if err != nil || len(trips) != 1 {
		t.Fatalf("ListTrips = %d, %v", len(trips), err)
	}
	plans, err := h.store.PlansByTrip(ctx, trips[0].ID)
	if err != nil || len(plans) != 1 || plans[0].Type != "parking" {
		t.Fatalf("PlansByTrip = %+v, %v", plans, err)
	}
	parts, err := h.store.PartsByPlan(ctx, plans[0].ID)
	if err != nil || len(parts) != 1 {
		t.Fatalf("PartsByPlan = %d, %v", len(parts), err)
	}
	d, err := h.store.ParkingDetailFor(ctx, parts[0].ID)
	if err != nil || d == nil {
		t.Fatalf("ParkingDetailFor = %v, %v (the confirm-hop drop this guards against)", d, err)
	}
	if d.CarPark != "Test Long Stay" || d.Service != "Self-park" || d.Registration != "TE57 ABC" {
		t.Errorf("persisted detail = %+v", *d)
	}
}
