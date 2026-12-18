package store

import (
	"testing"
	"time"
)

func TestCreatePlanWritesParkingDetail(t *testing.T) {
	s := newStore(t)
	if s == nil {
		return
	}
	owner := mkUser(t, s)
	trip := mkTrip(t, s, owner)

	plan, err := s.CreatePlan(ctx, CreatePlanPayload{
		TripID: trip, Type: "parking", Title: "Example Airport Long Stay",
		Parts: []CreatePlanPartPayload{{
			StartsAt: time.Date(2026, 9, 9, 6, 0, 0, 0, time.UTC),
			EndsAt:   g1ptr(time.Date(2026, 9, 16, 21, 0, 0, 0, time.UTC)),
			Parking: &ParkingDetail{
				CarPark: "Long Stay 2", Operator: "Test Parking Ltd",
				Terminal: "T5", Bay: "Zone C", EntryCode: "0000",
				Service: "Self-park", Registration: "TE57 ABC",
			},
			StartTZSource: "floating",
			EndTZSource:   "floating",
		}},
	}, owner)
	if err != nil {
		t.Fatalf("CreatePlan: %v", err)
	}
	parts, err := s.PartsByPlan(ctx, plan.ID)
	if err != nil || len(parts) != 1 {
		t.Fatalf("PartsByPlan = %d, %v", len(parts), err)
	}
	d, err := s.ParkingDetailFor(ctx, parts[0].ID)
	if err != nil || d == nil {
		t.Fatalf("ParkingDetailFor = %v, %v", d, err)
	}
	want := ParkingDetail{
		PlanPartID: parts[0].ID, CarPark: "Long Stay 2", Operator: "Test Parking Ltd",
		Terminal: "T5", Bay: "Zone C", EntryCode: "0000",
		Service: "Self-park", Registration: "TE57 ABC",
	}
	if *d != want {
		t.Errorf("detail = %+v, want %+v", *d, want)
	}
}

func TestParkingDetailForMissingReturnsNilNil(t *testing.T) {
	s := newStore(t)
	if s == nil {
		return
	}
	d, err := s.ParkingDetailFor(ctx, 999999)
	if d != nil || err != nil {
		t.Fatalf("ParkingDetailFor(missing) = %v, %v; want nil, nil", d, err)
	}
}

// TestUpdateParkingDetailUpserts covers both halves of the upsert: a part
// created without a detail (nil Parking writes an empty row, which is then
// deleted here to mimic a part predating its satellite) takes the edit, and a
// second edit changes only the fields it names.
func TestUpdateParkingDetailUpserts(t *testing.T) {
	s := newStore(t)
	if s == nil {
		return
	}
	owner := mkUser(t, s)
	trip := mkTrip(t, s, owner)
	plan, err := s.CreatePlan(ctx, CreatePlanPayload{
		TripID: trip, Type: "parking", Title: "Test Car Park",
		Parts: []CreatePlanPartPayload{{StartTZSource: "floating", StartsAt: time.Now()}},
	}, owner)
	if err != nil {
		t.Fatalf("CreatePlan: %v", err)
	}
	parts, err := s.PartsByPlan(ctx, plan.ID)
	if err != nil {
		t.Fatalf("PartsByPlan: %v", err)
	}
	partID := parts[0].ID
	if _, err := s.pool.Exec(ctx, `DELETE FROM parking_details WHERE plan_part_id = $1`, partID); err != nil {
		t.Fatal(err)
	}

	if err := s.UpdateParkingDetail(ctx, partID,
		ParkingDetailUpdate{CarPark: g1ptr("Short Stay"), Service: g1ptr("Valet")}); err != nil {
		t.Fatalf("update: %v", err)
	}
	d, err := s.ParkingDetailFor(ctx, partID)
	if err != nil || d == nil {
		t.Fatalf("ParkingDetailFor = %v, %v", d, err)
	}
	if d.CarPark != "Short Stay" || d.Service != "Valet" || d.Bay != "" {
		t.Errorf("after insert = %+v", *d)
	}

	if err := s.UpdateParkingDetail(ctx, partID, ParkingDetailUpdate{
		Operator: g1ptr("Test Parking Ltd"), Terminal: g1ptr("North"), Bay: g1ptr("Level 3"),
		EntryCode: g1ptr("1234"), Registration: g1ptr("TE57 XYZ"),
	}); err != nil {
		t.Fatalf("second update: %v", err)
	}
	d, err = s.ParkingDetailFor(ctx, partID)
	if err != nil || d == nil {
		t.Fatalf("ParkingDetailFor = %v, %v", d, err)
	}
	want := ParkingDetail{
		PlanPartID: partID, CarPark: "Short Stay", Operator: "Test Parking Ltd",
		Terminal: "North", Bay: "Level 3", EntryCode: "1234",
		Service: "Valet", Registration: "TE57 XYZ",
	}
	if *d != want {
		t.Errorf("after update = %+v, want %+v", *d, want)
	}
}
