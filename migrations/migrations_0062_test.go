package migrations_test

import (
	"context"
	"testing"

	"github.com/dpage/aerly/internal/testsupport"
)

// TestMigration0062ParkingType verifies the widened plans_type_check admits
// 'parking', that its satellite table has the expected columns, and that the
// down migration keeps an existing parking plan (as an excursion) rather than
// failing on the narrowed constraint.
func TestMigration0062ParkingType(t *testing.T) {
	pool := testsupport.NewPool(t)
	if pool == nil {
		return
	}
	ctx := context.Background()

	owner := testsupport.InsertUser(t, pool, "m62owner", false, true)
	var tripID, planID, partID int64
	if err := pool.QueryRow(ctx,
		`INSERT INTO trips (name, created_by) VALUES ('T', $1) RETURNING id`, owner,
	).Scan(&tripID); err != nil {
		t.Fatalf("insert trip: %v", err)
	}
	if err := pool.QueryRow(ctx,
		`INSERT INTO plans (trip_id, type) VALUES ($1, 'parking') RETURNING id`, tripID,
	).Scan(&planID); err != nil {
		t.Fatalf("expected a parking plan to insert: %v", err)
	}
	if err := pool.QueryRow(ctx, `
		INSERT INTO plan_parts (plan_id, starts_at) VALUES ($1, NOW()) RETURNING id`, planID,
	).Scan(&partID); err != nil {
		t.Fatalf("insert part: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO parking_details (plan_part_id, car_park) VALUES ($1, 'Test Long Stay')`, partID,
	); err != nil {
		t.Fatalf("insert parking_details: %v", err)
	}

	var n int
	if err := pool.QueryRow(ctx, `
		SELECT count(*) FROM information_schema.columns
		WHERE table_name = 'parking_details'
		  AND column_name IN ('plan_part_id','car_park','operator','terminal',
		                      'bay','entry_code','service','registration')`,
	).Scan(&n); err != nil {
		t.Fatalf("column query: %v", err)
	}
	if n != 8 {
		t.Fatalf("parking_details columns = %d, want 8", n)
	}

	_, down := readUpDown(t, "0062_parking")
	if _, err := pool.Exec(ctx, down); err != nil {
		t.Fatalf("apply 0062 down: %v", err)
	}
	var typ string
	if err := pool.QueryRow(ctx, `SELECT type FROM plans WHERE id = $1`, planID).Scan(&typ); err != nil {
		t.Fatalf("plan gone after down: %v", err)
	}
	if typ != "excursion" {
		t.Errorf("type after down = %q, want excursion", typ)
	}
	if tableExists(t, pool, "parking_details") {
		t.Error("parking_details still present after down")
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO plans (trip_id, type) VALUES ($1, 'parking')`, tripID,
	); err == nil {
		t.Error("expected the narrowed constraint to reject parking after down")
	}
}
