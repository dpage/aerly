package store

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
)

// seedExport builds two trips whose surroundings and plans differ in every way
// the bulk loaders read, and returns their ids with those of the people involved.
func seedExport(t *testing.T, s *Store) (users, trips, plans []int64) {
	t.Helper()
	owner, friend, other := mkUser(t, s), mkUser(t, s), mkUser(t, s)
	befriendStore(t, s, owner, friend)
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := s.pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	when := time.Date(2026, 6, 1, 9, 0, 0, 0, time.UTC)

	full, bare := mkTrip(t, s, owner), mkTrip(t, s, owner)
	addMember(t, s, full, friend, "viewer")
	addMember(t, s, full, other, "editor")
	exec(`INSERT INTO trip_passengers (trip_id, user_id) VALUES ($1, $2)`, full, friend)
	exec(`INSERT INTO trip_tags (trip_id, label_norm, label_display) VALUES ($1, 'work', 'Work'), ($1, 'event', 'Event')`, full)
	exec(`INSERT INTO trip_reminder_optin (trip_id, user_id, lead_hours) VALUES ($1, $2, 48)`, full, friend)
	exec(`INSERT INTO trip_no_checked_bags (trip_id, user_id) VALUES ($1, $2)`, full, friend)

	open, hidden, only, onBare := mkPlan(t, s, full, owner), mkPlan(t, s, full, owner), mkPlan(t, s, full, owner), mkPlan(t, s, bare, owner)
	setVisibility(t, s, hidden, "hidden_from", friend)
	setVisibility(t, s, only, "only_visible_to", friend, other)
	addPlanPassenger(t, s, open, owner)
	// On a plan of the second trip without any role there.
	addPlanPassenger(t, s, onBare, friend)
	addPlanPart(t, s, open, when.Add(time.Hour))
	addPlanPart(t, s, open, when)
	addPlanPart(t, s, onBare, when)
	exec(`INSERT INTO plan_alert_optin (plan_id, user_id) VALUES ($1, $2)`, open, friend)
	exec(`INSERT INTO plan_reminder_optin (plan_id, user_id, enabled, lead_hours) VALUES ($1, $3, true, 6), ($2, $3, false, 12)`,
		open, onBare, friend)
	exec(`INSERT INTO plan_links (plan_id, position, title, url) VALUES
		($1, 1, 'Second', 'https://example.com/2'), ($1, 0, 'First', 'https://example.com/1')`, open)
	for _, name := range []string{"a.pdf", "b.pdf"} {
		if _, err := s.CreatePlanAttachment(ctx, CreatePlanAttachmentPayload{
			PlanID: open, UploadedBy: &owner, StorageKey: "key-" + name, Filename: name, ContentType: "application/pdf", SizeBytes: 5,
		}); err != nil {
			t.Fatal(err)
		}
	}
	return []int64{owner, friend, other}, []int64{full, bare}, []int64{open, hidden, only, onBare}
}

// sameJSON compares two values as JSON, treating a nil list as an empty one.
func sameJSON(t *testing.T, what string, got, want any) {
	t.Helper()
	enc := func(v any) string {
		b, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		return strings.ReplaceAll(string(b), ":null", ":[]")
	}
	if g, w := enc(got), enc(want); g != w {
		t.Errorf("%s = %s, want %s", what, g, w)
	}
}

func must[T any](t *testing.T) func(v T, err error) T {
	return func(v T, err error) T {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
}

// Each bulk loader must agree with the single-item queries the trip page uses,
// for everyone involved.
func TestExportLoadersMatchSingleItemQueries(t *testing.T) {
	s := newStore(t)
	users, trips, plans := seedExport(t, s)
	for _, uid := range users {
		tx := must[map[int64]*TripExtras](t)(s.TripExtrasFor(ctx, trips, uid))
		for _, id := range trips {
			role, err := s.TripRole(ctx, id, uid)
			if errors.Is(err, ErrNotFound) {
				role = "viewer"
			} else if err != nil {
				t.Fatal(err)
			}
			sameJSON(t, "trip extras", tx[id], &TripExtras{
				Role:          role,
				Members:       must[[]*TripMember](t)(s.TripMembers(ctx, id)),
				Tags:          must[[]string](t)(s.TagsByTrip(ctx, id)),
				PassengerIDs:  must[[]int64](t)(s.TripPassengers(ctx, id)),
				IsPassenger:   must[bool](t)(s.IsTripPassenger(ctx, id, uid)),
				Reminder:      must[TripReminder](t)(s.TripReminderFor(ctx, id, uid)),
				NoCheckedBags: must[bool](t)(s.TripNoCheckedBags(ctx, id, uid)),
			})
		}

		visible := map[int64]*Plan{}
		for _, p := range must[[]*Plan](t)(s.VisiblePlansByTrips(ctx, trips, uid)) {
			visible[p.ID] = p
		}
		px := must[map[int64]*PlanExtras](t)(s.PlanExtrasFor(ctx, plans, uid))
		pax := must[map[int64][]int64](t)(s.PassengersByPlan(ctx, plans))
		for _, id := range plans {
			var want *Plan
			if mustCanView(t, s, id, uid) {
				want = must[*Plan](t)(s.PlanByID(ctx, id))
			}
			sameJSON(t, "visible plan", visible[id], want)

			vis, err := s.PlanVisibilityFor(ctx, id)
			if err != nil && !errors.Is(err, ErrNotFound) {
				t.Fatal(err)
			}
			atts := must[[]*PlanAttachment](t)(s.AttachmentsByPlan(ctx, id))
			for _, a := range atts {
				a.StorageKey = "" // left out of the bulk query on purpose
			}
			pids := pax[id]
			if pids == nil {
				pids = []int64{}
			}
			sameJSON(t, "plan extras", px[id], &PlanExtras{
				PassengerIDs:   pids,
				Visibility:     vis,
				AlertOptedIn:   must[bool](t)(s.PlanAlertOptedIn(ctx, id, uid)),
				Reminder:       must[PlanReminder](t)(s.PlanReminderFor(ctx, id, uid)),
				BookingDetails: must[bool](t)(s.CanSeeBookingDetails(ctx, id, uid)),
				Attachments:    atts,
				Links:          must[[]*PlanLink](t)(s.LinksByPlan(ctx, id)),
			})
		}
	}

	var want []*PlanPart
	for _, id := range plans {
		want = append(want, must[[]*PlanPart](t)(s.PartsByPlan(ctx, id))...)
	}
	sameJSON(t, "parts", must[[]*PlanPart](t)(s.PartsByPlans(ctx, plans)), want)
}

func TestExportLoaderErrors(t *testing.T) {
	s := newStore(t)
	_, trips, plans := seedExport(t, s)
	c := ctx
	tripExtras := func() error { _, err := s.TripExtrasFor(c, trips, 1); return err }
	planExtras := func() error { _, err := s.PlanExtrasFor(c, plans, 1); return err }
	parts := func() error { _, err := s.PartsByPlans(c, plans); return err }
	visible := func() error { _, err := s.VisiblePlansByTrips(c, trips, 1); return err }
	for _, tc := range []struct {
		table string
		load  func() error
	}{
		{"trip_no_checked_bags", tripExtras},
		{"trip_members", tripExtras},
		{"plan_alert_optin", planExtras},
		{"plan_attachments", planExtras},
		{"plan_links", planExtras},
		{"plan_parts", parts},
		{"plan_visibility", visible},
	} {
		if err := tc.load(); err != nil {
			t.Fatalf("with %s: %v", tc.table, err)
		}
		rename := func(from, to string) {
			if _, err := s.pool.Exec(ctx, "ALTER TABLE "+from+" RENAME TO "+to); err != nil {
				t.Fatal(err)
			}
		}
		rename(tc.table, tc.table+"_gone")
		if tc.load() == nil {
			t.Errorf("without %s: want an error", tc.table)
		}
		rename(tc.table+"_gone", tc.table)
	}
	c = g3CancelledCtx(t)
	for i, load := range []func() error{tripExtras, planExtras, parts, visible} {
		if load() == nil {
			t.Errorf("loader %d with a cancelled context: want an error", i)
		}
	}
}
