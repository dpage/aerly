package migrations_test

import (
	"context"
	"testing"

	"github.com/dpage/aerly/internal/testsupport"
)

// TestMigration0061PlanPartPlaces verifies the place columns default to blank
// and unresolved, and that the trigger forgets resolved places when (and only
// when) a coordinate moves, so the background sweep looks the part up again.
func TestMigration0061PlanPartPlaces(t *testing.T) {
	pool := testsupport.NewPool(t)
	if pool == nil {
		return
	}
	ctx := context.Background()

	owner := testsupport.InsertUser(t, pool, "m61owner", false, true)
	var tripID, planID, partID int64
	if err := pool.QueryRow(ctx,
		`INSERT INTO trips (name, created_by) VALUES ('T', $1) RETURNING id`, owner,
	).Scan(&tripID); err != nil {
		t.Fatalf("insert trip: %v", err)
	}
	if err := pool.QueryRow(ctx,
		`INSERT INTO plans (trip_id, type) VALUES ($1, 'hotel') RETURNING id`, tripID,
	).Scan(&planID); err != nil {
		t.Fatalf("insert plan: %v", err)
	}
	if err := pool.QueryRow(ctx, `
		INSERT INTO plan_parts (plan_id, starts_at, start_lat, start_lon)
		VALUES ($1, NOW(), 51.5072, -0.1276) RETURNING id`, planID,
	).Scan(&partID); err != nil {
		t.Fatalf("insert part: %v", err)
	}

	type places struct {
		startCity, startCountry, endCity, endCountry string
		resolved                                     bool
	}
	read := func() places {
		t.Helper()
		var p places
		if err := pool.QueryRow(ctx, `
			SELECT start_city, start_country, end_city, end_country, places_resolved
			FROM plan_parts WHERE id = $1`, partID,
		).Scan(&p.startCity, &p.startCountry, &p.endCity, &p.endCountry, &p.resolved); err != nil {
			t.Fatalf("select places: %v", err)
		}
		return p
	}
	resolve := func() {
		t.Helper()
		if _, err := pool.Exec(ctx, `
			UPDATE plan_parts
			SET start_city = 'London', start_country = 'gb',
			    end_city = 'London', end_country = 'gb', places_resolved = true
			WHERE id = $1`, partID); err != nil {
			t.Fatalf("resolve: %v", err)
		}
	}
	london := places{"London", "gb", "London", "gb", true}

	if got := read(); got != (places{}) {
		t.Fatalf("defaults = %+v, want blank and unresolved", got)
	}

	// Setting the places themselves does not move a coordinate, so the
	// trigger must leave them in place.
	resolve()
	if got := read(); got != london {
		t.Fatalf("after resolve = %+v, want %+v", got, london)
	}

	// Editing something other than the coordinates keeps the places.
	if _, err := pool.Exec(ctx,
		`UPDATE plan_parts SET start_label = 'Somewhere else' WHERE id = $1`, partID,
	); err != nil {
		t.Fatalf("update label: %v", err)
	}
	if got := read(); got != london {
		t.Fatalf("after label edit = %+v, want %+v", got, london)
	}

	// Each coordinate, including going from NULL to a value and back, blanks
	// the places and marks the part unresolved again.
	for _, set := range []string{
		`start_lat = 48.8566`,
		`start_lon = 2.3522`,
		`end_lat = 52.52`,
		`end_lon = 13.405`,
		`end_lat = NULL`,
	} {
		resolve()
		if _, err := pool.Exec(ctx,
			`UPDATE plan_parts SET `+set+` WHERE id = $1`, partID,
		); err != nil {
			t.Fatalf("update %s: %v", set, err)
		}
		if got := read(); got != (places{}) {
			t.Fatalf("after %s = %+v, want blank and unresolved", set, got)
		}
	}
}
