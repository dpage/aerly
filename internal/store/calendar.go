package store

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// CalendarToken is a per-user, per-(scope,resource) secret used to authenticate
// the read-only iCal feeds (not the session cookie, since calendar clients won't
// carry it). Regenerating revokes only that one resource's feed URL.
type CalendarToken struct {
	UserID     int64
	Scope      string // "me" | "friends" | "trip" | "plan"
	ResourceID int64  // trip/plan id for trip/plan scope; 0 for the "me"/"friends" scopes
	Token      string
	CreatedAt  time.Time
}

// validCalendarScope reports whether scope is one of the three feed scopes.
func validCalendarScope(scope string) bool {
	switch scope {
	case "me", "friends", "trip", "plan":
		return true
	default:
		return false
	}
}

// normalizeCalendarResource clamps resource_id to 0 for the whole-account
// scopes ("me"/"friends", which have no resource) and rejects a missing id for
// trip/plan scopes.
func normalizeCalendarResource(scope string, resourceID int64) (int64, error) {
	if scope == "me" || scope == "friends" {
		return 0, nil
	}
	if resourceID <= 0 {
		return 0, errors.New("resource id required for trip/plan calendar scope")
	}
	return resourceID, nil
}

// CalendarToken returns the user's token for the given scope+resource, issuing
// one if absent. The (user_id, scope, resource_id) primary key means a user has
// at most one token per resource feed; the token both authenticates the user
// and pins which resource its feed may surface.
func (s *Store) CalendarToken(ctx context.Context, userID int64, scope string, resourceID int64) (*CalendarToken, error) {
	if !validCalendarScope(scope) {
		return nil, errors.New("invalid calendar scope")
	}
	rid, err := normalizeCalendarResource(scope, resourceID)
	if err != nil {
		return nil, err
	}
	var ct CalendarToken
	err = s.pool.QueryRow(ctx,
		`SELECT user_id, scope, resource_id, token, created_at
		   FROM calendar_tokens WHERE user_id = $1 AND scope = $2 AND resource_id = $3`,
		userID, scope, rid,
	).Scan(&ct.UserID, &ct.Scope, &ct.ResourceID, &ct.Token, &ct.CreatedAt)
	if err == nil {
		return &ct, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	// No token yet — issue one.
	return s.RegenerateCalendarToken(ctx, userID, scope, rid)
}

// RegenerateCalendarToken issues a fresh token for the scope+resource, revoking
// the old one (the unique (user_id, scope, resource_id) row is overwritten, so
// only that resource's prior feed URL stops authenticating — other trip/plan
// feeds are untouched).
func (s *Store) RegenerateCalendarToken(ctx context.Context, userID int64, scope string, resourceID int64) (*CalendarToken, error) {
	if !validCalendarScope(scope) {
		return nil, errors.New("invalid calendar scope")
	}
	rid, err := normalizeCalendarResource(scope, resourceID)
	if err != nil {
		return nil, err
	}
	tok, err := generateToken()
	if err != nil {
		return nil, err
	}
	var ct CalendarToken
	err = s.pool.QueryRow(ctx,
		`INSERT INTO calendar_tokens (user_id, scope, resource_id, token, created_at)
		 VALUES ($1, $2, $3, $4, NOW())
		 ON CONFLICT (user_id, scope, resource_id)
		   DO UPDATE SET token = EXCLUDED.token, created_at = NOW()
		 RETURNING user_id, scope, resource_id, token, created_at`,
		userID, scope, rid, tok,
	).Scan(&ct.UserID, &ct.Scope, &ct.ResourceID, &ct.Token, &ct.CreatedAt)
	if err != nil {
		return nil, err
	}
	return &ct, nil
}

// ListCalendarTokens returns all of the user's tokens, ordered by
// (scope, resource_id) for stable output.
func (s *Store) ListCalendarTokens(ctx context.Context, userID int64) ([]*CalendarToken, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT user_id, scope, resource_id, token, created_at
		   FROM calendar_tokens WHERE user_id = $1 ORDER BY scope, resource_id`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*CalendarToken
	for rows.Next() {
		var ct CalendarToken
		if err := rows.Scan(&ct.UserID, &ct.Scope, &ct.ResourceID, &ct.Token, &ct.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, &ct)
	}
	return out, rows.Err()
}

// RevokeCalendarToken deletes the named token if it belongs to userID. Scoping
// the delete to the owner means one user cannot revoke another's feed by
// guessing the token string. Returns ErrNotFound if no such row was the
// caller's.
func (s *Store) RevokeCalendarToken(ctx context.Context, userID int64, token string) error {
	tag, err := s.pool.Exec(ctx,
		`DELETE FROM calendar_tokens WHERE user_id = $1 AND token = $2`, userID, token)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// CalendarTokenInfo identifies what a feed token authorizes: the owning user
// plus the exact (scope, resource) the token was issued for. The feed handler
// checks the requested feed against this so a per-resource token only ever
// surfaces its own resource.
type CalendarTokenInfo struct {
	UserID     int64
	Scope      string
	ResourceID int64
}

// CalendarTokenByValue resolves a feed token to its owner and the (scope,
// resource) it authorizes, or ErrNotFound if the token is unknown.
func (s *Store) CalendarTokenByValue(ctx context.Context, token string) (*CalendarTokenInfo, error) {
	var info CalendarTokenInfo
	err := s.pool.QueryRow(ctx,
		`SELECT user_id, scope, resource_id FROM calendar_tokens WHERE token = $1`, token).
		Scan(&info.UserID, &info.Scope, &info.ResourceID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	return &info, nil
}

// CalendarEvent is one row's worth of data the ICS renderer needs for a
// VEVENT: the part's time range and place plus the owning plan's identity
// fields. It is assembled here (visibility-gated) rather than depending on the
// backend-core DTO assembly, so the feed is self-contained.
type CalendarEvent struct {
	PartID          int64
	PlanID          int64
	Type            string // plan type: flight|train|hotel|...
	Title           string
	ConfirmationRef string
	Notes           string
	StartsAt        time.Time
	EndsAt          *time.Time
	StartTZ         string
	EndTZ           string
	StartTZSource   string // timing.Source: what each zone, or its absence, means
	EndTZSource     string
	StartLabel      string
	EndLabel        string
	Status          string // planned|confirmed|cancelled
	UpdatedAt       time.Time
	// Trip identity, carried so the feed can emit one all-day "trip band" event
	// per trip (issue #101). TripStartsOn/TripEndsOn are the trip's stored DATE
	// span when set; the renderer falls back to the parts' own date range when
	// they're null.
	TripID       int64
	TripName     string
	TripStartsOn *time.Time
	TripEndsOn   *time.Time
}

// calendarEventSelect is the shared projection + visibility-gated FROM/WHERE
// for the three feed scopes. $1 is always the viewer (token owner). The gate is
// built from planVisibleExpr (the single source of truth in plans.go) so the
// calendar feed can never drift from the canonical spec §4 rule again — a plan
// hidden from the token owner is absent from every feed, and another user's
// token (a different $1) can never surface the owner's private plans.
//
// A flight leg of a multi-leg plan is titled by its own flight number, as the
// tracker titles it (see flightPartTitle): the plan's title names only the
// outbound flight ("LX3537 VIE ↔ ZRH"), so stamping it on every leg captions
// the connecting and return flights with the outbound's number and route. A
// single-leg plan keeps its own title, falling back to the flight number when
// that title is blank, which is flightPartTitle's rule too. The extra COALESCE
// arms are for the LEFT JOIN: fd.ident is absent on every non-flight part, and
// on a flight part whose details have not been fetched yet, and the column must
// not come back NULL.
//
// The confirmation reference is blanked for a viewer the plan is merely shared
// with (bookingDetailsVisibleExpr, issue #163), so a friends feed or a shared
// trip's feed never carries someone else's booking reference.
var calendarEventSelect = `
	SELECT part.id, part.plan_id, pl.type,
	       CASE WHEN pl.type <> 'flight' THEN pl.title
	            WHEN (SELECT count(*) FROM plan_parts sib
	                  WHERE sib.plan_id = pl.id) > 1
	            THEN COALESCE(NULLIF(fd.ident, ''), pl.title)
	            ELSE COALESCE(NULLIF(pl.title, ''), fd.ident, pl.title) END,
	       CASE WHEN ` + bookingDetailsVisibleExpr("pl", "t", "$1") + `
	            THEN pl.confirmation_ref ELSE '' END,
	       pl.notes, part.starts_at, part.ends_at, part.start_tz, part.end_tz,
	       part.start_tz_source, part.end_tz_source,
	       part.start_label, part.end_label, part.status, part.updated_at,
	       t.id, t.name, t.starts_on, t.ends_on
	  FROM plan_parts part
	  JOIN plans pl ON pl.id = part.plan_id
	  JOIN trips t ON t.id = pl.trip_id
	  LEFT JOIN flight_details fd ON fd.plan_part_id = part.id
	 WHERE part.dismissed_at IS NULL
	   AND ` + planVisibleExpr("pl", "t", "$1")

func scanCalendarEvents(rows pgx.Rows) ([]*CalendarEvent, error) {
	defer rows.Close()
	var out []*CalendarEvent
	for rows.Next() {
		var e CalendarEvent
		if err := rows.Scan(&e.PartID, &e.PlanID, &e.Type, &e.Title,
			&e.ConfirmationRef, &e.Notes, &e.StartsAt, &e.EndsAt,
			&e.StartTZ, &e.EndTZ, &e.StartTZSource, &e.EndTZSource, &e.StartLabel, &e.EndLabel,
			&e.Status, &e.UpdatedAt,
			&e.TripID, &e.TripName, &e.TripStartsOn, &e.TripEndsOn); err != nil {
			return nil, err
		}
		out = append(out, &e)
	}
	return out, rows.Err()
}

// calendarMineExpr restricts the "me" feed to the trips/plans on the viewer's
// own "My trips" list (issue #76): trips they created, plus plans/trips they are
// travelling on as a passenger. Without this, the personal feed surfaced every
// plan merely *visible* to the viewer — including friends' trips shared with
// them — which is what leaked friends' trips into the subscribed calendar. The
// §4 visibility gate in calendarEventSelect still applies on top, so a hidden
// plan on an owned/passenger trip is never exposed.
//
// {P}=plans alias, {T}=trips alias, {V}=viewer placeholder. Mirrors the
// frontend "My trips" filter (owner || viewer_is_passenger) and the passenger
// check in IsTripPassenger.
func calendarMineExpr(plan, trip, viewer string) string {
	return strings.NewReplacer("{P}", plan, "{T}", trip, "{V}", viewer).Replace(`(
	       {T}.created_by = {V}
	    OR EXISTS (SELECT 1 FROM plan_passengers pp
	               WHERE pp.plan_id = {P}.id AND pp.user_id = {V})
	    OR EXISTS (SELECT 1 FROM trip_passengers tp
	               WHERE tp.trip_id = {T}.id AND tp.user_id = {V})
	)`)
}

// CalendarEventsForUser returns the plan_parts on the viewer's own trips — the
// "me" feed. "Own" means trips they created plus plans/trips they're a passenger
// on (issue #76); friends' trips merely shared with the viewer are excluded so
// the personal calendar matches the app's "Your trips" tab.
func (s *Store) CalendarEventsForUser(ctx context.Context, viewerID int64) ([]*CalendarEvent, error) {
	rows, err := s.pool.Query(ctx,
		calendarEventSelect+` AND `+calendarMineExpr("pl", "t", "$1")+
			` ORDER BY part.starts_at ASC, part.id ASC`, viewerID)
	if err != nil {
		return nil, err
	}
	return scanCalendarEvents(rows)
}

// CalendarTripsForUser returns the dated trips on the viewer's own "My trips"
// list (created by them or with them as a trip passenger), so the "me" feed can
// band a trip that has nothing booked yet. Only the ID, name, dates and
// UpdatedAt are filled.
func (s *Store) CalendarTripsForUser(ctx context.Context, viewerID int64) ([]*Trip, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT t.id, t.name, t.starts_on, t.ends_on, t.updated_at
		  FROM trips t
		 WHERE t.starts_on IS NOT NULL AND t.ends_on IS NOT NULL
		   AND (t.created_by = $1
		        OR EXISTS (SELECT 1 FROM trip_passengers tp
		                   WHERE tp.trip_id = t.id AND tp.user_id = $1))
		 ORDER BY t.id`, viewerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*Trip
	for rows.Next() {
		var t Trip
		if err := rows.Scan(&t.ID, &t.Name, &t.StartsOn, &t.EndsOn, &t.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, &t)
	}
	return out, rows.Err()
}

// CalendarEventsForFriends returns the plan_parts a friend has shared with the
// viewer but which are not on the viewer's own trips — the "friends" feed. It is
// the exact complement of CalendarEventsForUser within the §4-visible set, so
// the two feeds partition what the viewer can see and a plan never lands in both
// calendars. The split mirrors the app's two trip tabs: "My trips" is
// owner-or-passenger, "Friends' trips" is everything else shared with them.
func (s *Store) CalendarEventsForFriends(ctx context.Context, viewerID int64) ([]*CalendarEvent, error) {
	// COALESCE(...) because "is this mine?" is three-valued: a trip whose creator
	// has since been deleted has created_by NULL, and a bare NOT would drop such
	// a row from this feed as well as the "me" one. Unknown means "not mine".
	rows, err := s.pool.Query(ctx,
		calendarEventSelect+` AND NOT COALESCE(`+calendarMineExpr("pl", "t", "$1")+`, FALSE)`+
			` ORDER BY part.starts_at ASC, part.id ASC`, viewerID)
	if err != nil {
		return nil, err
	}
	return scanCalendarEvents(rows)
}

// CalendarEventsForTrip returns the viewer-visible plan_parts of one trip — the
// "trip" feed. Parts the viewer can't see are silently omitted, so a hidden
// plan never leaks even within a trip the viewer is on.
func (s *Store) CalendarEventsForTrip(ctx context.Context, viewerID, tripID int64) ([]*CalendarEvent, error) {
	rows, err := s.pool.Query(ctx,
		calendarEventSelect+` AND pl.trip_id = $2 ORDER BY part.starts_at ASC, part.id ASC`,
		viewerID, tripID)
	if err != nil {
		return nil, err
	}
	return scanCalendarEvents(rows)
}

// CalendarEventsForPlan returns the viewer-visible plan_parts of one plan — the
// single-plan feed (stays live so a delayed flight updates on next refresh). If
// the plan is not visible to the viewer the result is empty.
func (s *Store) CalendarEventsForPlan(ctx context.Context, viewerID, planID int64) ([]*CalendarEvent, error) {
	rows, err := s.pool.Query(ctx,
		calendarEventSelect+` AND pl.id = $2 ORDER BY part.starts_at ASC, part.id ASC`,
		viewerID, planID)
	if err != nil {
		return nil, err
	}
	return scanCalendarEvents(rows)
}
