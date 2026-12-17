package handlers

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

// TestMergeTrip covers POST /api/trips/{id}/merge (issue #175): the permission
// checks, every plan in the source trip moving to the destination, and the
// emptied source being deleted only on request. The store's own test covers
// alerts and notifications following their plans.
func TestMergeTrip(t *testing.T) {
	e := setup(t, nil, nil)
	ctx := context.Background()
	owner := e.user(t, "owner", false)
	editor := e.user(t, "editor", false)
	stranger := e.user(t, "stranger", false)
	super := e.user(t, "super", true)
	e.befriend(t, owner, editor)

	out := time.Date(2026, 6, 1, 9, 0, 0, 0, time.UTC)
	planCount := func(tid int64) int {
		t.Helper()
		var n int
		if err := e.pool.QueryRow(ctx, `SELECT count(*) FROM plans WHERE trip_id = $1`, tid).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	merge := func(src int64, body any, as int64) *httptest.ResponseRecorder {
		return e.req(t, "POST", fmt.Sprintf("/api/trips/%d/merge", src), body, as)
	}

	t.Run("rejections", func(t *testing.T) {
		src := newTrip(t, e, owner, "Source")
		dst := newTrip(t, e, owner, "Dest")
		others := newTrip(t, e, stranger, "Others")
		// editor may edit src but does not own it.
		if w := e.req(t, "POST", fmt.Sprintf("/api/trips/%d/members", src),
			map[string]any{"user_id": editor, "role": "editor"}, owner); w.Code != 200 {
			t.Fatalf("add member: %d", w.Code)
		}
		if w := e.req(t, "POST", fmt.Sprintf("/api/trips/%d/members", dst),
			map[string]any{"user_id": editor, "role": "editor"}, owner); w.Code != 200 {
			t.Fatalf("add member: %d", w.Code)
		}
		newFlightPlan(t, e, src, owner, "BA1", out)

		cases := []struct {
			name string
			path string
			body any
			as   int64
			want int
		}{
			{"bad id", "/api/trips/x/merge", map[string]any{"trip_id": dst}, owner, http.StatusBadRequest},
			{"bad body", fmt.Sprintf("/api/trips/%d/merge", src), map[string]any{"bogus": 1}, owner, http.StatusBadRequest},
			{"missing trip_id", fmt.Sprintf("/api/trips/%d/merge", src), map[string]any{}, owner, http.StatusBadRequest},
			{"into itself", fmt.Sprintf("/api/trips/%d/merge", src), map[string]any{"trip_id": src}, owner, http.StatusBadRequest},
			{"not editor on source", fmt.Sprintf("/api/trips/%d/merge", src), map[string]any{"trip_id": others}, stranger, http.StatusForbidden},
			{"not editor on dest", fmt.Sprintf("/api/trips/%d/merge", src), map[string]any{"trip_id": others}, owner, http.StatusForbidden},
			{"delete needs owner", fmt.Sprintf("/api/trips/%d/merge", src), map[string]any{"trip_id": dst, "delete_source": true}, editor, http.StatusForbidden},
			{"dest missing", fmt.Sprintf("/api/trips/%d/merge", src), map[string]any{"trip_id": dst + 1000}, super, http.StatusNotFound},
		}
		for _, c := range cases {
			if w := e.req(t, "POST", c.path, c.body, c.as); w.Code != c.want {
				t.Errorf("%s: got %d %s, want %d", c.name, w.Code, w.Body.String(), c.want)
			}
		}
		if n := planCount(src); n != 1 {
			t.Errorf("a rejected merge moved plans: %d left in source, want 1", n)
		}
	})

	t.Run("moves plans and keeps source", func(t *testing.T) {
		src := newTrip(t, e, owner, "Source")
		dst := newTrip(t, e, owner, "Dest")
		if w := e.req(t, "POST", fmt.Sprintf("/api/trips/%d/members", src),
			map[string]any{"user_id": editor, "role": "editor"}, owner); w.Code != 200 {
			t.Fatalf("add member: %d", w.Code)
		}
		if w := e.req(t, "POST", fmt.Sprintf("/api/trips/%d/members", dst),
			map[string]any{"user_id": editor, "role": "editor"}, owner); w.Code != 200 {
			t.Fatalf("add member: %d", w.Code)
		}
		newFlightPlan(t, e, src, owner, "BA2", out)
		newFlightPlan(t, e, src, owner, "BA3", out.Add(48*time.Hour))
		newFlightPlan(t, e, dst, owner, "BA4", out)

		// An editor (not the owner) may merge when keeping the source.
		w := merge(src, map[string]any{"trip_id": dst}, editor)
		if w.Code != http.StatusOK {
			t.Fatalf("merge = %d %s", w.Code, w.Body.String())
		}
		got := decodeBody[map[string]any](t, w)
		if got["moved"] != float64(2) || got["source_deleted"] != false {
			t.Errorf("merge response = %v, want moved 2, source_deleted false", got)
		}
		if n := planCount(dst); n != 3 {
			t.Errorf("dest holds %d plans, want 3", n)
		}
		if w := e.req(t, "GET", fmt.Sprintf("/api/trips/%d", src), nil, owner); w.Code != http.StatusOK {
			t.Errorf("source trip should survive: GET = %d", w.Code)
		}
	})

	t.Run("owner deletes the emptied source", func(t *testing.T) {
		src := newTrip(t, e, owner, "Source")
		dst := newTrip(t, e, owner, "Dest")
		newFlightPlan(t, e, src, owner, "BA5", out)
		w := merge(src, map[string]any{"trip_id": dst, "delete_source": true}, owner)
		if w.Code != http.StatusOK {
			t.Fatalf("merge = %d %s", w.Code, w.Body.String())
		}
		if got := decodeBody[map[string]any](t, w); got["moved"] != float64(1) || got["source_deleted"] != true {
			t.Errorf("merge response = %v, want moved 1, source_deleted true", got)
		}
		if w := e.req(t, "GET", fmt.Sprintf("/api/trips/%d", src), nil, owner); w.Code == http.StatusOK {
			t.Error("source trip should be gone after a merge that deletes it")
		}
		if n := planCount(dst); n != 1 {
			t.Errorf("dest holds %d plans, want 1", n)
		}
	})
}
