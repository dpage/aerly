package store

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// Bulk loaders for the full data export (issue #203). Each reads many trips or
// plans in one query, where the trip page reads them one at a time: a
// long-standing user has far too many trips to ask per trip.

// TripExtras is what surrounds a trip row in the API, as one viewer sees it.
type TripExtras struct {
	// Role is the viewer's trip_members role, or "viewer" without a row.
	Role          string
	Members       []*TripMember
	Tags          []string
	PassengerIDs  []int64
	IsPassenger   bool
	Reminder      TripReminder
	NoCheckedBags bool
}

// TripExtrasFor returns the surroundings of each named trip for viewerID, keyed
// by trip id. There is no visibility gate: the caller passes trips the viewer
// may already see, such as those from ListTrips.
func (s *Store) TripExtrasFor(ctx context.Context, tripIDs []int64, viewerID int64) (map[int64]*TripExtras, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT t.id,
		       COALESCE((SELECT tm.role FROM trip_members tm
		                  WHERE tm.trip_id = t.id AND tm.user_id = $2), 'viewer'),
		       EXISTS (SELECT 1 FROM plan_passengers pp
		                 JOIN plans pl ON pl.id = pp.plan_id
		                WHERE pl.trip_id = t.id AND pp.user_id = $2)
		         OR EXISTS (SELECT 1 FROM trip_passengers tp
		                     WHERE tp.trip_id = t.id AND tp.user_id = $2),
		       ARRAY(SELECT tp.user_id FROM trip_passengers tp
		              WHERE tp.trip_id = t.id ORDER BY tp.user_id),
		       ARRAY(SELECT tt.label_display FROM trip_tags tt
		              WHERE tt.trip_id = t.id ORDER BY tt.label_norm),
		       r.user_id IS NOT NULL,
		       COALESCE(r.lead_hours, 24),
		       EXISTS (SELECT 1 FROM trip_no_checked_bags b
		                WHERE b.trip_id = t.id AND b.user_id = $2)
		FROM trips t
		LEFT JOIN trip_reminder_optin r ON r.trip_id = t.id AND r.user_id = $2
		WHERE t.id = ANY($1)`, tripIDs, viewerID)
	if err != nil {
		return nil, err
	}
	out := make(map[int64]*TripExtras, len(tripIDs))
	var id int64
	var x TripExtras
	if _, err := pgx.ForEachRow(rows, []any{&id, &x.Role, &x.IsPassenger, &x.PassengerIDs, &x.Tags,
		&x.Reminder.OptedIn, &x.Reminder.LeadHours, &x.NoCheckedBags}, func() error {
		e := x
		out[id] = &e
		return nil
	}); err != nil {
		return nil, err
	}

	// Same order as TripMembers.
	rows, err = s.pool.Query(ctx, `
		SELECT trip_id, user_id, role, added_at
		FROM trip_members WHERE trip_id = ANY($1)
		ORDER BY trip_id,
			CASE role WHEN 'owner' THEN 0 WHEN 'editor' THEN 1 ELSE 2 END,
			user_id`, tripIDs)
	if err != nil {
		return nil, err
	}
	var m TripMember
	_, err = pgx.ForEachRow(rows, []any{&m.TripID, &m.UserID, &m.Role, &m.AddedAt}, func() error {
		if e := out[m.TripID]; e != nil {
			row := m
			e.Members = append(e.Members, &row)
		}
		return nil
	})
	return out, err
}

// VisiblePlansByTrips returns the plans of the named trips that viewerID may
// see under planVisibleExpr, ordered by trip then plan id. There is no
// superuser bypass: an export is of the viewer's own data, whoever they are.
func (s *Store) VisiblePlansByTrips(ctx context.Context, tripIDs []int64, viewerID int64) ([]*Plan, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT `+prefixed(planColumns, "pl.")+`
		FROM plans pl
		JOIN trips t ON t.id = pl.trip_id
		WHERE pl.trip_id = ANY($2) AND `+planVisibleExpr("pl", "t", "$1")+`
		ORDER BY pl.trip_id, pl.id`, viewerID, tripIDs)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (*Plan, error) { return scanPlan(row) })
}

// PartsByPlans is PartsByPlan for many plans at once, grouped by plan id and in
// the same order within each.
func (s *Store) PartsByPlans(ctx context.Context, planIDs []int64) ([]*PlanPart, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT `+planPartColumns+`
		FROM plan_parts part
		JOIN plans pl ON pl.id = part.plan_id
		WHERE part.plan_id = ANY($1)
		ORDER BY part.plan_id, part.seq, part.starts_at, part.id`, planIDs)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (*PlanPart, error) { return scanPart(row) })
}

// PlanExtras is what surrounds a plan row in the API, as one viewer sees it.
type PlanExtras struct {
	PassengerIDs []int64
	// Visibility is nil for the default "everyone on the trip".
	Visibility   *PlanVisibility
	AlertOptedIn bool
	Reminder     PlanReminder
	// BookingDetails is whether the viewer may see the plan's booking details
	// (see bookingDetailsVisibleExpr). The rest is loaded either way, so
	// whoever renders the plan must blank them when it is false.
	BookingDetails bool
	Attachments    []*PlanAttachment
	Links          []*PlanLink
}

// PlanExtrasFor returns the surroundings of each named plan for viewerID, keyed
// by plan id. There is no visibility gate: the caller passes plans the viewer
// may already see.
func (s *Store) PlanExtrasFor(ctx context.Context, planIDs []int64, viewerID int64) (map[int64]*PlanExtras, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT pl.id,
		       ARRAY(SELECT pp.user_id FROM plan_passengers pp
		              WHERE pp.plan_id = pl.id ORDER BY pp.user_id),
		       COALESCE(pv.mode, ''),
		       ARRAY(SELECT m.user_id FROM plan_visibility_members m
		              WHERE m.plan_id = pl.id ORDER BY m.user_id),
		       EXISTS (SELECT 1 FROM plan_alert_optin ao
		                WHERE ao.plan_id = pl.id AND ao.user_id = $1),
		       CASE WHEN r.enabled THEN 'on' WHEN r.enabled = false THEN 'off' ELSE 'inherit' END,
		       COALESCE(r.lead_hours, 24),
		       `+bookingDetailsVisibleExpr("pl", "t", "$1")+`
		FROM plans pl
		JOIN trips t ON t.id = pl.trip_id
		LEFT JOIN plan_visibility pv ON pv.plan_id = pl.id
		LEFT JOIN plan_reminder_optin r ON r.plan_id = pl.id AND r.user_id = $1
		WHERE pl.id = ANY($2)`, viewerID, planIDs)
	if err != nil {
		return nil, err
	}
	out := make(map[int64]*PlanExtras, len(planIDs))
	var id int64
	var x PlanExtras
	var mode string
	var named []int64
	if _, err := pgx.ForEachRow(rows, []any{&id, &x.PassengerIDs, &mode, &named, &x.AlertOptedIn,
		&x.Reminder.Override, &x.Reminder.LeadHours, &x.BookingDetails}, func() error {
		e := x
		if mode != "" {
			e.Visibility = &PlanVisibility{PlanID: id, Mode: mode, UserIDs: named}
		}
		out[id] = &e
		return nil
	}); err != nil {
		return nil, err
	}

	// Same order as AttachmentsByPlan. The storage key is not read: nothing
	// that lists attachments in bulk has a use for it.
	rows, err = s.pool.Query(ctx, `
		SELECT id, plan_id, uploaded_by, filename, content_type, size_bytes, created_at
		FROM plan_attachments WHERE plan_id = ANY($1)
		ORDER BY created_at DESC, id DESC`, planIDs)
	if err != nil {
		return nil, err
	}
	var a PlanAttachment
	if _, err := pgx.ForEachRow(rows, []any{&a.ID, &a.PlanID, &a.UploadedBy, &a.Filename, &a.ContentType,
		&a.SizeBytes, &a.CreatedAt}, func() error {
		if e := out[a.PlanID]; e != nil {
			row := a
			e.Attachments = append(e.Attachments, &row)
		}
		return nil
	}); err != nil {
		return nil, err
	}

	// Same order as LinksByPlan.
	rows, err = s.pool.Query(ctx, `
		SELECT id, plan_id, position, title, url
		FROM plan_links WHERE plan_id = ANY($1)
		ORDER BY position, id`, planIDs)
	if err != nil {
		return nil, err
	}
	var l PlanLink
	_, err = pgx.ForEachRow(rows, []any{&l.ID, &l.PlanID, &l.Position, &l.Title, &l.URL}, func() error {
		if e := out[l.PlanID]; e != nil {
			row := l
			e.Links = append(e.Links, &row)
		}
		return nil
	})
	return out, err
}
