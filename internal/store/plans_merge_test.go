package store

import (
	"errors"
	"testing"
)

// TestMergeTripPlans covers MergeTripPlans and the shared movePlansTx (issue
// #175): every plan moves, flight alerts and notifications follow their plans,
// the source is deleted only on request, and each failing statement rolls the
// whole merge back. One database serves every step; the error cases run last
// because they break the schema.
func TestMergeTripPlans(t *testing.T) {
	s := newStore(t)
	owner := mkUser(t, s)

	tripOf := func(table string, id int64) int64 {
		t.Helper()
		var tid int64
		if err := s.pool.QueryRow(ctx, `SELECT trip_id FROM `+table+` WHERE id = $1`, id).Scan(&tid); err != nil {
			t.Fatalf("%s %d: %v", table, id, err)
		}
		return tid
	}
	tripExists := func(id int64) bool {
		t.Helper()
		var ok bool
		if err := s.pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM trips WHERE id = $1)`, id).Scan(&ok); err != nil {
			t.Fatal(err)
		}
		return ok
	}

	// Rejections that touch nothing.
	src := mkTrip(t, s, owner)
	dst := mkTrip(t, s, owner)
	if _, err := s.MergeTripPlans(ctx, src, src, false); err == nil {
		t.Error("merging a trip into itself should fail")
	}
	if _, err := s.MergeTripPlans(ctx, src, 999999999, false); !errors.Is(err, ErrNotFound) {
		t.Errorf("missing destination: err = %v, want ErrNotFound", err)
	}
	if n, err := s.MergeTripPlans(ctx, src, dst, false); err != nil || n != 0 {
		t.Errorf("empty source: moved %d, err %v; want 0, nil", n, err)
	}

	// A plan with a flight alert and a notification, plus a second plan.
	planID, partID := seedFlightPart(t, s, owner, "BA117")
	src = tripOf("plans", planID)
	mkPlan(t, s, src, owner)
	alert, err := s.InsertFlightAlert(ctx, FlightAlert{
		UserID: owner, PlanPartID: partID, PlanID: planID, TripID: src,
		Ident: "BA117", Kind: "delayed", Status: "delayed", Message: "Delayed",
	})
	if err != nil {
		t.Fatal(err)
	}
	note, err := s.InsertNotification(ctx, Notification{
		UserID: owner, Kind: "share", TripID: &src, PlanID: &planID, Message: "Shared",
	})
	if err != nil {
		t.Fatal(err)
	}

	n, err := s.MergeTripPlans(ctx, src, dst, true)
	if err != nil || n != 2 {
		t.Fatalf("merge: moved %d, err %v; want 2, nil", n, err)
	}
	if tripExists(src) {
		t.Error("source trip should be deleted")
	}
	if got := tripOf("plans", planID); got != dst {
		t.Errorf("plan trip = %d, want %d", got, dst)
	}
	if got := tripOf("flight_alerts", alert.ID); got != dst {
		t.Errorf("flight alert trip = %d, want %d", got, dst)
	}
	if got := tripOf("notifications", note.ID); got != dst {
		t.Errorf("notification trip = %d, want %d", got, dst)
	}

	// Each failing statement aborts the merge and leaves the plans where they
	// were. Break the schema from the last statement backwards.
	failing := func(name string, merge func() error) {
		t.Helper()
		if err := merge(); err == nil {
			t.Errorf("%s: merge should fail", name)
		}
		if got := tripOf("plans", planID); got != dst {
			t.Errorf("%s: plan moved to %d despite the failure", name, got)
		}
		if !tripExists(dst) {
			t.Errorf("%s: trip deleted despite the failure", name)
		}
	}
	back := mkTrip(t, s, owner)
	if _, err := s.pool.Exec(ctx, `
		CREATE FUNCTION refuse_delete() RETURNS trigger LANGUAGE plpgsql AS
		  $$ BEGIN RAISE EXCEPTION 'refused'; END $$;
		CREATE TRIGGER refuse_delete BEFORE DELETE ON trips
		  FOR EACH ROW EXECUTE FUNCTION refuse_delete()`); err != nil {
		t.Fatal(err)
	}
	failing("delete", func() error { _, err := s.MergeTripPlans(ctx, dst, back, true); return err })
	for _, table := range []string{"notifications", "flight_alerts"} {
		if _, err := s.pool.Exec(ctx, `DROP TABLE `+table+` CASCADE`); err != nil {
			t.Fatal(err)
		}
		failing(table, func() error { _, err := s.MergeTripPlans(ctx, dst, back, false); return err })
		failing("MovePlan "+table, func() error { return s.MovePlan(ctx, planID, back) })
	}
	if _, err := s.pool.Exec(ctx, `ALTER TABLE plans RENAME COLUMN trip_id TO trip_ref`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.MergeTripPlans(ctx, dst, back, false); err == nil {
		t.Error("merge with plans.trip_id gone should fail")
	}
	if _, err := s.pool.Exec(ctx, `ALTER TABLE trips RENAME TO trips_gone`); err != nil {
		t.Fatal(err)
	}
	if _, err := s.MergeTripPlans(ctx, dst, back, false); err == nil {
		t.Error("merge with trips gone should fail")
	}

	s.pool.Close()
	if _, err := s.MergeTripPlans(ctx, dst, back, false); err == nil {
		t.Error("merge on a closed pool should fail")
	}
	if err := s.MovePlan(ctx, planID, back); err == nil {
		t.Error("MovePlan on a closed pool should fail")
	}
}
