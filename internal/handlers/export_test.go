package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/dpage/aerly/internal/api"
	"github.com/dpage/aerly/internal/config"
	"github.com/dpage/aerly/internal/store"
)

func export(t *testing.T, e *testEnv, query string, asUser int64) api.DataExportDTO {
	t.Helper()
	w := e.req(t, "GET", "/api/me/export"+query, nil, asUser)
	if w.Code != http.StatusOK {
		t.Fatalf("export%s = %d %s", query, w.Code, w.Body.String())
	}
	return decodeBody[api.DataExportDTO](t, w)
}

func exportNames(d api.DataExportDTO) []string {
	names := []string{}
	for _, tr := range d.Trips {
		names = append(names, tr.Name)
	}
	slices.Sort(names)
	return names
}

func mustReq(t *testing.T, e *testEnv, method, path string, body any, asUser int64) {
	t.Helper()
	if w := e.req(t, method, path, body, asUser); w.Code >= 300 {
		t.Fatalf("%s %s = %d %s", method, path, w.Code, w.Body.String())
	}
}

// exportEnv has a viewer who sees another user's trips in every way there is,
// and some they can't see at all.
type exportEnv struct {
	*testEnv
	viewer, friend, former, stranger int64
	trips                            map[string]int64
	plans                            map[string]int64
}

func newExportEnv(t *testing.T) *exportEnv {
	e := &exportEnv{testEnv: setup(t, nil, nil), trips: map[string]int64{}, plans: map[string]int64{}}
	e.viewer = e.user(t, "viewer", false)
	e.friend = e.user(t, "friend", false)
	e.former = e.user(t, "former", false)
	e.stranger = e.user(t, "stranger", false)
	e.befriend(t, e.viewer, e.friend)
	when := time.Date(2026, 6, 1, 9, 0, 0, 0, time.UTC)
	trip := func(owner int64, name string) int64 {
		id := newTrip(t, e.testEnv, owner, name)
		e.trips[name] = id
		e.plans[name] = newFlightPlan(t, e.testEnv, id, owner, "BA100", when)
		return id
	}
	trip(e.viewer, "own")
	addMember(t, e.testEnv, trip(e.friend, "as viewer"), e.viewer, "viewer")
	addMember(t, e.testEnv, trip(e.friend, "as editor"), e.viewer, "editor")
	id := trip(e.friend, "as passenger")
	mustReq(t, e.testEnv, "POST", "/api/trips/"+itoa(id)+"/passengers", map[string]any{"user_id": e.viewer}, e.friend)
	id = trip(e.friend, "as editor and passenger")
	mustReq(t, e.testEnv, "POST", "/api/trips/"+itoa(id)+"/passengers", map[string]any{"user_id": e.viewer}, e.friend)
	addMember(t, e.testEnv, id, e.viewer, "editor")
	// A passenger on one plan only, with no role on the trip.
	trip(e.friend, "one plan")
	e.plans["one plan, not shared"] = newFlightPlan(t, e.testEnv, e.trips["one plan"], e.friend, "BA200", when)
	mustReq(t, e.testEnv, "POST", "/api/plans/"+itoa(e.plans["one plan"])+"/passengers", map[string]any{"user_id": e.viewer}, e.friend)
	// Shared with all friends, which adds no member row; a row overrides it.
	for name, role := range map[string]string{
		"all friends edit": "editor", "all friends view": "viewer", "all friends edit, viewer row": "editor",
	} {
		mustReq(t, e.testEnv, "PUT", "/api/trips/"+itoa(trip(e.friend, name))+"/share-all-friends", map[string]any{"role": role}, e.friend)
	}
	addMember(t, e.testEnv, e.trips["all friends edit, viewer row"], e.viewer, "viewer")
	trip(e.friend, "private")
	// Ending a friendship leaves the share in place but stops it counting.
	addMember(t, e.testEnv, trip(e.former, "from a former friend"), e.viewer, "viewer")
	trip(e.stranger, "a stranger's")
	return e
}

func TestExportFilters(t *testing.T) {
	e := newExportEnv(t)
	friend := itoa(e.friend)
	viewed := []string{"all friends edit, viewer row", "all friends view", "as viewer"}
	edited := []string{"all friends edit", "as editor", "as editor and passenger"}
	friendTrips := slices.Concat(viewed, edited, []string{"as passenger", "one plan"})
	for name, tc := range map[string]struct {
		query   string
		want    []string
		filters api.ExportFiltersDTO
	}{
		"default is own trips only": {"", []string{"own"}, api.ExportFiltersDTO{Owner: []string{"me"}}},
		"owner me":                  {"?owner=me", []string{"own"}, api.ExportFiltersDTO{Owner: []string{"me"}}},
		"own id is me":              {"?owner=" + itoa(e.viewer), []string{"own"}, api.ExportFiltersDTO{Owner: []string{"me"}}},
		"one friend":                {"?owner=" + friend, friendTrips, api.ExportFiltersDTO{Owner: []string{friend}}},
		"me and a friend": {"?owner=" + friend + ",me", append([]string{"own"}, friendTrips...),
			api.ExportFiltersDTO{Owner: []string{"me", friend}}},
		"repeated owner": {"?owner=" + friend + "&owner=me", append([]string{"own"}, friendTrips...),
			api.ExportFiltersDTO{Owner: []string{"me", friend}}},
		"all owners": {"?owner=all", append([]string{"own"}, friendTrips...),
			api.ExportFiltersDTO{Owner: []string{"all"}}},
		"editor": {"?share=editor&owner=" + friend, edited,
			api.ExportFiltersDTO{Owner: []string{friend}, Share: []string{"editor"}}},
		"passenger, including on one plan": {"?share=passenger&owner=" + friend,
			[]string{"as editor and passenger", "as passenger", "one plan"},
			api.ExportFiltersDTO{Owner: []string{friend}, Share: []string{"passenger"}}},
		"viewer leaves out passengers": {"?share=viewer&owner=" + friend, viewed,
			api.ExportFiltersDTO{Owner: []string{friend}, Share: []string{"viewer"}}},
		"either of two types": {"?share=viewer,editor&owner=" + friend,
			slices.Concat(viewed, edited),
			api.ExportFiltersDTO{Owner: []string{friend}, Share: []string{"editor", "viewer"}}},
		"every type is everything shared": {"?share=viewer,editor,passenger&owner=" + friend, friendTrips,
			api.ExportFiltersDTO{Owner: []string{friend}, Share: []string{"editor", "viewer", "passenger"}}},
		"share leaves own trips alone": {"?share=editor&owner=all",
			slices.Concat(edited, []string{"own"}),
			api.ExportFiltersDTO{Owner: []string{"all"}, Share: []string{"editor"}}},
		"dates apply too": {"?owner=all&share=viewer&from=2026-06-02&to=2026-06-30", nil,
			api.ExportFiltersDTO{From: "2026-06-02", To: "2026-06-30", Owner: []string{"all"}, Share: []string{"viewer"}}},
	} {
		t.Run(name, func(t *testing.T) {
			d := export(t, e.testEnv, tc.query, e.viewer)
			want := append([]string{}, tc.want...)
			slices.Sort(want)
			if got := exportNames(d); !slices.Equal(got, want) {
				t.Errorf("trips = %q, want %q", got, want)
			}
			if got, want := fmt.Sprintf("%+v", d.Filters), fmt.Sprintf("%+v", tc.filters); got != want {
				t.Errorf("filters = %s, want %s", got, want)
			}
		})
	}

	if w := e.req(t, "GET", "/api/me/export?owner="+itoa(e.former), nil, e.viewer); w.Code != http.StatusBadRequest {
		t.Errorf("former friend as owner = %d, want 400", w.Code)
	}

	// The role in the file is the one the trip page gives, however it was shared.
	for _, tr := range export(t, e.testEnv, "?owner=all", e.viewer).Trips {
		page := decodeBody[api.TripDTO](t, e.req(t, "GET", "/api/trips/"+itoa(tr.ID), nil, e.viewer))
		if tr.MyRole != page.MyRole || tr.ShareAllFriendsRole != page.ShareAllFriendsRole {
			t.Errorf("%s: roles = %q, %q; trip page has %q, %q", tr.Name,
				tr.MyRole, tr.ShareAllFriendsRole, page.MyRole, page.ShareAllFriendsRole)
		}
	}

	// Someone given a single plan gets that plan and no other.
	for _, q := range []string{"?owner=all", "?share=passenger&owner=" + friend} {
		for _, tr := range export(t, e.testEnv, q, e.viewer).Trips {
			if tr.Name == "one plan" && (len(tr.Plans) != 1 || tr.Plans[0].ID != e.plans["one plan"]) {
				t.Errorf("%s: plans = %+v, want only %d", q, tr.Plans, e.plans["one plan"])
			}
		}
	}
}

// A viewer who was given one plan without being a passenger on it counts as a
// viewer, as the app shows them.
func TestExportPlanSharedWithAllFriends(t *testing.T) {
	e := setup(t, nil, nil)
	owner, viewer := e.user(t, "owner", false), e.user(t, "viewer", false)
	e.befriend(t, owner, viewer)
	when := time.Date(2026, 6, 1, 9, 0, 0, 0, time.UTC)
	tid := newTrip(t, e, owner, "Trip")
	shared := newFlightPlan(t, e, tid, owner, "BA100", when)
	newFlightPlan(t, e, tid, owner, "BA200", when)
	if _, err := e.pool.Exec(context.Background(),
		`UPDATE plans SET share_all_friends = true WHERE id = $1`, shared); err != nil {
		t.Fatal(err)
	}
	d := export(t, e, "?owner=all&share=viewer", viewer)
	if len(d.Trips) != 1 || len(d.Trips[0].Plans) != 1 || d.Trips[0].Plans[0].ID != shared {
		t.Errorf("trips = %+v, want only plan %d", d.Trips, shared)
	}
	if got := export(t, e, "?owner=all&share=editor,passenger", viewer).Trips; len(got) != 0 {
		t.Errorf("editor or passenger = %+v, want none", got)
	}
}

func TestExportRejectsBadFilters(t *testing.T) {
	e := setup(t, nil, nil)
	viewer, friend, stranger := e.user(t, "viewer", false), e.user(t, "friend", false), e.user(t, "stranger", false)
	e.befriend(t, viewer, friend)
	// Asked, but not accepted.
	if _, err := e.store.RequestFriendship(context.Background(), viewer, stranger, ""); err != nil {
		t.Fatal(err)
	}
	newTrip(t, e, stranger, "Not yours")
	for _, q := range []string{
		"from=2026-13-01", "to=yesterday", "from=", "from=2026-01-01&from=2026-02-01",
		"to=2026-01-01,2026-02-01", "from=2026-02-02&to=2026-02-01",
		"owner=", "owner=others", "owner=0", "owner=-1", "owner=me,", "owner=all,me", "owner=ME",
		"share=owner&owner=all", "share=&owner=all", "share=viewer", "share=viewer&owner=me",
		"form=2026-01-01", "owner=me;share=viewer", "owner=%zz",
	} {
		if w := e.req(t, "GET", "/api/me/export?"+q, nil, viewer); w.Code != http.StatusBadRequest {
			t.Errorf("%s = %d, want 400; body=%s", q, w.Code, w.Body.String())
		}
	}
	// A stranger reads the same as nobody at all.
	known := e.req(t, "GET", "/api/me/export?owner="+itoa(stranger), nil, viewer)
	nobody := e.req(t, "GET", "/api/me/export?owner=999999", nil, viewer)
	if known.Code != http.StatusBadRequest || nobody.Code != known.Code || nobody.Body.String() != known.Body.String() {
		t.Errorf("stranger = %d %s, nobody = %d %s", known.Code, known.Body, nobody.Code, nobody.Body)
	}
	// A friend who has shared nothing isn't a mistake.
	if d := export(t, e, "?owner="+itoa(friend), viewer); d.Trips == nil || len(d.Trips) != 0 {
		t.Errorf("friend with nothing shared: trips = %#v, want an empty list", d.Trips)
	}
}

func TestExportDateRange(t *testing.T) {
	e := setup(t, nil, nil)
	uid := e.user(t, "owner", false)
	mustReq(t, e, "POST", "/api/trips", map[string]any{
		"name": "New Year", "starts_on": "2026-12-28", "ends_on": "2027-01-03"}, uid)
	newTrip(t, e, uid, "Undated")
	tid := newTrip(t, e, uid, "June")
	newFlightPlan(t, e, tid, uid, "BA100", time.Date(2026, 6, 1, 9, 0, 0, 0, time.UTC))
	newFlightPlan(t, e, tid, uid, "BA101", time.Date(2026, 6, 9, 9, 0, 0, 0, time.UTC))
	for q, want := range map[string][]string{
		"":                               {"June", "New Year", "Undated"},
		"?from=2026-01-01&to=2026-12-31": {"June", "New Year"},
		"?from=2027-01-01":               {"New Year"},
		"?to=2026-06-05":                 {"June"},
	} {
		d := export(t, e, q, uid)
		if got := exportNames(d); !slices.Equal(got, want) {
			t.Errorf("%q: trips = %q, want %q", q, got, want)
		}
		// A trip that only partly overlaps is still whole.
		for _, tr := range d.Trips {
			if tr.Name == "June" && len(tr.Plans) != 2 {
				t.Errorf("%q: June has %d plans, want 2", q, len(tr.Plans))
			}
		}
	}
}

// Superusers can open any trip in the app; the export is still their own data.
func TestExportGivesSuperusersNoExtra(t *testing.T) {
	e := setup(t, nil, nil)
	admin, other := e.user(t, "admin", true), e.user(t, "other", false)
	newTrip(t, e, other, "Private")
	if d := export(t, e, "?owner=all", admin); len(d.Trips) != 0 {
		t.Errorf("trips = %q, want none", exportNames(d))
	}
}

// The export must say exactly what the trip list does about a trip and what the
// trip page does about its plans, for the people who may see everything and for
// those who may not.
func TestExportMatchesTripPages(t *testing.T) {
	e := withAttachments(t, setup(t, nil, &config.Config{}), 1<<20)
	owner, viewer, other := e.user(t, "owner", false), e.user(t, "viewer", false), e.user(t, "other", false)
	e.befriend(t, owner, viewer)
	e.befriend(t, owner, other)
	when := time.Date(2026, 6, 1, 9, 0, 0, 0, time.UTC)
	tid := newTrip(t, e, owner, "Trip")
	addMember(t, e, tid, viewer, "viewer")
	addMember(t, e, tid, other, "editor")
	mustReq(t, e, "PUT", "/api/trips/"+itoa(tid)+"/tags", map[string]any{"labels": []string{"work", "Conference"}}, owner)

	flight := newFlightPlan(t, e, tid, owner, "BA100", when)
	mustReq(t, e, "PATCH", "/api/plans/"+itoa(flight), map[string]any{
		"ticket_number": "TICKET-1", "cost_amount": 123.45, "cost_currency": "GBP",
		"links": []map[string]any{
			{"title": "Boarding pass", "url": "https://example.com/bp.png"},
			{"title": "Receipt", "url": "https://example.com/receipt"},
		}}, owner)
	for _, name := range []string{"one.pdf", "two.pdf"} {
		if w := e.uploadFile(t, "/api/plans/"+itoa(flight)+"/attachments", name, "application/pdf",
			[]byte("%PDF-1.4 test"), owner); w.Code >= 300 {
			t.Fatalf("upload = %d %s", w.Code, w.Body.String())
		}
	}
	travelPlan(t, e, tid, owner, "hotel", "Test Hotel", when.Add(72*time.Hour))
	hidden := newFlightPlan(t, e, tid, owner, "BA666", when)
	hideFrom(t, e, hidden, viewer)
	for _, sql := range []string{
		`INSERT INTO trip_reminder_optin (trip_id, user_id, lead_hours) VALUES ($1, $2, 48)`,
		`INSERT INTO trip_no_checked_bags (trip_id, user_id) VALUES ($1, $2)`,
	} {
		if _, err := e.pool.Exec(context.Background(), sql, tid, viewer); err != nil {
			t.Fatal(err)
		}
	}
	for _, sql := range []string{
		`INSERT INTO plan_alert_optin (plan_id, user_id) VALUES ($1, $2)`,
		`INSERT INTO plan_reminder_optin (plan_id, user_id, enabled, lead_hours) VALUES ($1, $2, false, 6)`,
	} {
		if _, err := e.pool.Exec(context.Background(), sql, flight, viewer); err != nil {
			t.Fatal(err)
		}
	}

	for name, uid := range map[string]int64{"owner": owner, "viewer": viewer, "editor": other} {
		t.Run(name, func(t *testing.T) {
			w := e.req(t, "GET", "/api/me/export?owner=all", nil, uid)
			if w.Code != http.StatusOK {
				t.Fatalf("export = %d %s", w.Code, w.Body.String())
			}
			trips := decodeBody[map[string]any](t, w)["trips"].([]any)
			if len(trips) != 1 {
				t.Fatalf("trips = %d, want 1", len(trips))
			}
			page := decodeBody[[]map[string]any](t, e.req(t, "GET", "/api/trips", nil, uid))[0]
			page["plans"] = decodeBody[map[string]any](t, e.req(t, "GET", "/api/trips/"+itoa(tid), nil, uid))["plans"]
			// What the export leaves off the parts on purpose; see exportPlans.
			for _, doc := range []map[string]any{page, trips[0].(map[string]any)} {
				for _, p := range doc["plans"].([]any) {
					for _, part := range p.(map[string]any)["parts"].([]any) {
						for _, k := range []string{"owner", "trip_owner_id", "passengers", "title", "supplier_name"} {
							delete(part.(map[string]any), k)
						}
					}
				}
			}
			got, _ := json.MarshalIndent(trips[0], "", " ")
			want, _ := json.MarshalIndent(page, "", " ")
			if string(got) != string(want) {
				t.Errorf("export and trip pages differ\nexport: %s\npages: %s", got, want)
			}

			body := w.Body.String()
			booking := uid != viewer
			for _, s := range []string{"PNR", "TICKET-1", "123.45", "https://example.com/bp.png", "BA666"} {
				if strings.Contains(body, s) != booking {
					t.Errorf("%q in export = %v, want %v", s, !booking, booking)
				}
			}
		})
	}
}

func TestExportFile(t *testing.T) {
	e := setup(t, nil, nil)
	ctx := context.Background()
	owner, friend := e.user(t, "owner", false), e.user(t, "friend", false)
	e.befriend(t, owner, friend)
	tid := newTrip(t, e, owner, "Trip")
	addMember(t, e, tid, friend, "viewer")
	pid := newFlightPlan(t, e, tid, owner, "BA100", time.Date(2026, 6, 1, 9, 0, 0, 0, time.UTC))

	if w := e.req(t, "GET", "/api/me/export", nil, 0); w.Code != http.StatusUnauthorized {
		t.Errorf("anonymous = %d, want 401", w.Code)
	}

	var secrets []string
	for _, body := range []map[string]any{
		{"scope": "me"}, {"scope": "trip", "id": tid}, {"scope": "plan", "id": pid},
	} {
		w := e.req(t, "POST", "/api/calendar/tokens", body, owner)
		if w.Code >= 300 {
			t.Fatalf("calendar token %v = %d %s", body, w.Code, w.Body.String())
		}
		secrets = append(secrets, decodeBody[map[string]any](t, w)["token"].(string))
	}
	if _, err := e.pool.Exec(ctx, `INSERT INTO trip_feeds (trip_id, url) VALUES ($1, 'https://example.com/secret.ics')`, tid); err != nil {
		t.Fatal(err)
	}
	secrets = append(secrets, "secret.ics", "token", "feed")

	w := e.req(t, "GET", "/api/me/export", nil, owner)
	if w.Code != http.StatusOK {
		t.Fatalf("export = %d %s", w.Code, w.Body.String())
	}
	d := decodeBody[api.DataExportDTO](t, w)
	if want := `attachment; filename="aerly-export-` + d.ExportedAt.Format(time.DateOnly) + `.json"`; w.Header().Get("Content-Disposition") != want {
		t.Errorf("Content-Disposition = %q, want %q", w.Header().Get("Content-Disposition"), want)
	}
	if got := w.Header().Get("Cache-Control"); got != "no-store" {
		t.Errorf("Cache-Control = %q", got)
	}
	if d.FormatVersion != 1 || d.User.ID != owner {
		t.Errorf("version %d for user %d", d.FormatVersion, d.User.ID)
	}
	if want := []api.ExportPersonDTO{{ID: friend, Username: "friend", Name: "friend"}}; !slices.Equal(d.People, want) {
		t.Errorf("people = %+v, want %+v", d.People, want)
	}
	for _, s := range secrets {
		if strings.Contains(w.Body.String(), s) {
			t.Errorf("export contains %q", s)
		}
	}
}

func TestExportNothing(t *testing.T) {
	e := setup(t, nil, nil)
	w := e.req(t, "GET", "/api/me/export", nil, e.user(t, "new", false))
	if body := w.Body.String(); w.Code != http.StatusOK ||
		!strings.Contains(body, `"trips": []`) || !strings.Contains(body, `"people": []`) {
		t.Errorf("export = %d %s, want empty lists", w.Code, body)
	}
}

func TestExportStoreErrors(t *testing.T) {
	for _, tc := range []struct{ breaks, query string }{
		{"DROP TABLE trip_tags CASCADE", "?owner=me"},
		{"DROP TABLE plan_alert_optin CASCADE", "?owner=me"},
		{"ALTER TABLE plan_attachments DROP COLUMN filename", "?owner=me"},
		{"ALTER TABLE plan_links DROP COLUMN title", "?owner=me"},
		{"ALTER TABLE trip_members DROP COLUMN added_at", "?owner=me"},
		{"ALTER TABLE plans DROP COLUMN website", "?owner=me"},
		{"ALTER TABLE plan_parts DROP COLUMN seq", "?owner=me"},
		{"ALTER TABLE flight_details DROP COLUMN ident", "?owner=me"},
		{"ALTER TABLE friendships DROP COLUMN requested_at", "?owner=999999"},
		{"ALTER TABLE trips DROP COLUMN name", "?owner=me"},
	} {
		t.Run(tc.breaks, func(t *testing.T) {
			e := setup(t, nil, nil)
			uid := e.user(t, "owner", false)
			newFlightPlan(t, e, newTrip(t, e, uid, "Trip"), uid, "BA100", time.Date(2026, 6, 1, 9, 0, 0, 0, time.UTC))
			if _, err := e.pool.Exec(context.Background(), tc.breaks); err != nil {
				t.Fatal(err)
			}
			if w := e.req(t, "GET", "/api/me/export"+tc.query, nil, uid); w.Code != http.StatusInternalServerError {
				t.Errorf("code = %d, want 500; body=%s", w.Code, w.Body.String())
			}
		})
	}
}

// A trip's owner is who created it; a co-owner may do more than an editor, so
// they count as one, and a trip whose creator has gone belongs to nobody.
func TestExportShareOfCoOwnedTrip(t *testing.T) {
	me, them := int64(1), int64(2)
	f, err := parseExportFilter("owner=2&share=editor", me)
	if err != nil {
		t.Fatal(err)
	}
	if !f.wantsShare(&store.Trip{CreatedBy: &them}, &store.TripExtras{
		Members: []*store.TripMember{{UserID: them, Role: "owner"}, {UserID: me, Role: "owner"}},
	}, me) {
		t.Error("a co-owner should count as an editor")
	}
	if f.wants(&store.Trip{}) {
		t.Error("a trip with no owner should not match a named one")
	}
	f.allOwners = true
	if !f.wants(&store.Trip{}) {
		t.Error("a trip with no owner should match all")
	}
}
