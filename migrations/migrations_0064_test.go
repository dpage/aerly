package migrations_test

import (
	"context"
	"testing"

	"github.com/dpage/aerly/internal/testsupport"
)

// TestMigration0064Rederive verifies every trip is queued for its flag to be
// derived again, and only parts with an end at Geneva airport have their places
// looked up again.
func TestMigration0064Rederive(t *testing.T) {
	pool := testsupport.NewPool(t)
	if pool == nil {
		return
	}
	ctx := context.Background()
	owner := testsupport.InsertUser(t, pool, "m64owner", false, true)
	var tripID, planID int64
	if err := pool.QueryRow(ctx, `
		INSERT INTO trips (name, created_by, place_reconciled) VALUES ('T', $1, true) RETURNING id`, owner,
	).Scan(&tripID); err != nil {
		t.Fatalf("insert trip: %v", err)
	}
	if err := pool.QueryRow(ctx,
		`INSERT INTO plans (trip_id, type) VALUES ($1, 'flight') RETURNING id`, tripID,
	).Scan(&planID); err != nil {
		t.Fatalf("insert plan: %v", err)
	}
	const elsewhereLat, elsewhereLon = 51.1, -0.1
	parts := []struct {
		name                   string
		sLat, sLon, eLat, eLon float64
		wantResolved           bool
		id                     int64
	}{
		{name: "from Geneva", sLat: 46.238098, sLon: 6.10895, eLat: elsewhereLat, eLon: elsewhereLon},
		{name: "to Geneva", sLat: elsewhereLat, sLon: elsewhereLon, eLat: 46.2381, eLon: 6.109},
		{name: "elsewhere", sLat: elsewhereLat, sLon: elsewhereLon, eLat: 46.2556, eLon: 6.1081, wantResolved: true},
	}
	for i := range parts {
		p := &parts[i]
		if err := pool.QueryRow(ctx, `
			INSERT INTO plan_parts (plan_id, starts_at, start_lat, start_lon, end_lat, end_lon, places_resolved)
			VALUES ($1, NOW(), $2, $3, $4, $5, true) RETURNING id`,
			planID, p.sLat, p.sLon, p.eLat, p.eLon,
		).Scan(&p.id); err != nil {
			t.Fatalf("insert part %s: %v", p.name, err)
		}
	}

	up, down := readUpDown(t, "0064_rederive_trip_flags")
	for _, sql := range []string{up, down} {
		if _, err := pool.Exec(ctx, sql); err != nil {
			t.Fatalf("apply 0064: %v", err)
		}
	}
	var reconciled bool
	if err := pool.QueryRow(ctx, `SELECT place_reconciled FROM trips WHERE id = $1`, tripID).Scan(&reconciled); err != nil {
		t.Fatal(err)
	}
	if reconciled {
		t.Error("trip is still marked reconciled")
	}
	for _, p := range parts {
		var got bool
		if err := pool.QueryRow(ctx, `SELECT places_resolved FROM plan_parts WHERE id = $1`, p.id).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != p.wantResolved {
			t.Errorf("%s: places_resolved = %v, want %v", p.name, got, p.wantResolved)
		}
	}
}
