package store

import (
	"reflect"
	"testing"
	"time"
)

// TestPartDetailsFor checks the batch reader returns, for every plan type,
// exactly what the single-part reader does, and leaves out a part with no
// satellite row.
func TestPartDetailsFor(t *testing.T) {
	s := newStore(t)
	if s.pool == nil {
		return
	}
	owner := mkUser(t, s)
	trip := mkTrip(t, s, owner)
	now := time.Date(2026, 5, 1, 9, 0, 0, 0, time.UTC)

	var parts []*PlanPart
	for _, typ := range []string{"flight", "hotel", "train", "ground", "dining",
		"excursion", "ice_cream", "meeting", "event", "vehicle_hire", "parking"} {
		plan, err := s.CreatePlan(ctx, CreatePlanPayload{
			TripID: trip, Type: typ, Title: "Test " + typ,
			Parts: []CreatePlanPartPayload{{
				StartsAt: now, EndsAt: g1ptr(now.Add(time.Hour)),
				StartTZSource: "floating", EndTZSource: "floating",
			}},
		}, owner)
		if err != nil {
			t.Fatalf("create %s plan: %v", typ, err)
		}
		pp, err := s.PartsByPlan(ctx, plan.ID)
		if err != nil {
			t.Fatal(err)
		}
		parts = append(parts, pp...)
	}
	// A hotel part whose satellite row has gone.
	orphan := *parts[1]
	if _, err := s.pool.Exec(ctx, `DELETE FROM hotel_details WHERE plan_part_id = $1`, orphan.ID); err != nil {
		t.Fatal(err)
	}

	got, err := s.PartDetailsFor(ctx, parts)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := got[orphan.ID]; ok {
		t.Errorf("part %d with no satellite is in the map", orphan.ID)
	}
	if len(got) != len(parts)-1 {
		t.Errorf("got %d entries, want %d", len(got), len(parts)-1)
	}
	for _, p := range parts {
		if p.ID == orphan.ID {
			continue
		}
		var want, have any
		var err error
		d := got[p.ID]
		switch p.Type {
		case "flight":
			want, err = s.FlightDetailFor(ctx, p.ID)
			have = d.Flight
		case "hotel":
			want, err = s.HotelDetailFor(ctx, p.ID)
			have = d.Hotel
		case "train":
			want, err = s.TrainDetailFor(ctx, p.ID)
			have = d.Train
		case "ground":
			want, err = s.GroundDetailFor(ctx, p.ID)
			have = d.Ground
		case "dining":
			want, err = s.DiningDetailFor(ctx, p.ID)
			have = d.Dining
		case "excursion":
			want, err = s.ExcursionDetailFor(ctx, p.ID)
			have = d.Excursion
		case "ice_cream":
			want, err = s.IceCreamDetailFor(ctx, p.ID)
			have = d.IceCream
		case "meeting":
			want, err = s.MeetingDetailFor(ctx, p.ID)
			have = d.Meeting
		case "event":
			want, err = s.EventDetailFor(ctx, p.ID)
			have = d.Event
		case "vehicle_hire":
			want, err = s.VehicleHireDetailFor(ctx, p.ID)
			have = d.VehicleHire
		case "parking":
			want, err = s.ParkingDetailFor(ctx, p.ID)
			have = d.Parking
		}
		if err != nil {
			t.Fatal(err)
		}
		if reflect.ValueOf(have).IsNil() || !reflect.DeepEqual(have, want) {
			t.Errorf("%s: batch = %+v, single = %+v", p.Type, have, want)
		}
	}

	// No parts: no queries, an empty map.
	if m, err := s.PartDetailsFor(ctx, nil); err != nil || len(m) != 0 {
		t.Errorf("PartDetailsFor(nil) = %v, %v", m, err)
	}

	// A query failure comes back as an error.
	if _, err := s.pool.Exec(ctx, `DROP TABLE train_details`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.PartDetailsFor(ctx, parts); err == nil {
		t.Error("PartDetailsFor with a missing table returned no error")
	}
}
