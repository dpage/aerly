package store

import (
	"context"
	"testing"

	"github.com/dpage/aerly/internal/testsupport"
)

// The flag round-trips, is idempotent both ways, and reaches the alert
// recipient row only for the user who set it, on that trip's plans.
func TestTripNoCheckedBags(t *testing.T) {
	s := New(testsupport.NewPool(t))
	ctx := context.Background()
	owner := testsupport.InsertUser(t, s.pool, "owner", false, true)
	pax := testsupport.InsertUser(t, s.pool, "pax", false, true)
	planID, _ := seedFlightPart(t, s, owner, "BA2")
	if _, err := s.pool.Exec(ctx, `INSERT INTO plan_passengers (plan_id, user_id) VALUES ($1, $2)`, planID, pax); err != nil {
		t.Fatalf("add pax: %v", err)
	}
	var tripID int64
	if err := s.pool.QueryRow(ctx, `SELECT trip_id FROM plans WHERE id = $1`, planID).Scan(&tripID); err != nil {
		t.Fatalf("trip id: %v", err)
	}
	otherTrip := seedTrip(t, s, owner)

	if on, err := s.TripNoCheckedBags(ctx, tripID, owner); err != nil || on {
		t.Fatalf("default = (%v,%v), want (false,nil)", on, err)
	}
	for range 2 {
		if err := s.SetTripNoCheckedBags(ctx, tripID, owner); err != nil {
			t.Fatalf("set: %v", err)
		}
	}
	// A flag on another trip must not leak onto this trip's plans.
	if err := s.SetTripNoCheckedBags(ctx, otherTrip, pax); err != nil {
		t.Fatalf("set other trip: %v", err)
	}
	if on, _ := s.TripNoCheckedBags(ctx, tripID, owner); !on {
		t.Fatal("after set = false, want true")
	}

	recips, err := s.AlertRecipientsWithPrefs(ctx, planID)
	if err != nil {
		t.Fatalf("AlertRecipientsWithPrefs: %v", err)
	}
	got := map[int64]bool{}
	for _, r := range recips {
		got[r.UserID] = r.NoCheckedBags
	}
	if !got[owner] || got[pax] {
		t.Fatalf("NoCheckedBags by user = %v, want owner only", got)
	}

	for range 2 {
		if err := s.ClearTripNoCheckedBags(ctx, tripID, owner); err != nil {
			t.Fatalf("clear: %v", err)
		}
	}
	if on, _ := s.TripNoCheckedBags(ctx, tripID, owner); on {
		t.Fatal("after clear = true, want false")
	}
}
