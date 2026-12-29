package store

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/dpage/aerly/internal/timing"
)

// Plan is a booking: the unit of sharing, privacy, passengers, and
// confirmation identity. Its timeline entries are PlanParts; the per-type
// detail lives in a 1:1 satellite selected by Type.
type Plan struct {
	ID              int64
	TripID          int64
	Type            string // flight|train|hotel|ground|vehicle_hire|parking|dining|excursion|ice_cream|meeting|event
	Title           string
	ConfirmationRef string
	TicketNumber    string // e-ticket / ticket number, when known (issue #22)
	Notes           string
	Source          string   // manual|paste|upload|email
	CostAmount      *float64 // booking total, nil when unknown (issue #22)
	CostCurrency    string   // ISO 4217 code for CostAmount, e.g. "GBP"
	// Supplier contact block — who the booking is with and how to reach them
	// about it. Consistent across every plan type (sits alongside
	// confirmation_ref), distinct from the per-type service detail.
	SupplierName string
	ContactEmail string
	ContactPhone string
	Website      string
	// ShareAllFriends, when true, grants every accepted friend of the trip
	// owner a plan-scoped view of this plan (computed at read time).
	ShareAllFriends bool
	CreatedBy       *int64
	CreatedAt       time.Time
	UpdatedAt       time.Time
}

// PlanPart is the spine: one timeline entry — a time range with a start and
// end place, a status, and an optional supersession link. Type-specific data
// hangs off the matching *Detail satellite keyed on the part id.
type PlanPart struct {
	ID       int64
	PlanID   int64
	Type     string // mirror of the owning plan's type, for convenience
	Seq      int
	StartsAt time.Time
	EndsAt   *time.Time
	StartTZ  string
	EndTZ    string
	// Where each end's zone came from. A non-empty zone is always confirmed or
	// inferred; an empty one unknown (a true instant) or floating (the UTC
	// digits are local wall-clock time).
	StartTZSource string // timing.Source: confirmed | inferred | unknown | floating
	EndTZSource   string // timing.Source: confirmed | inferred | unknown | floating
	StartLabel    string
	StartLat      *float64
	StartLon      *float64
	StartAddress  string
	EndLabel      string
	EndLat        *float64
	EndLon        *float64
	EndAddress    string
	// Coords pinned by the user (a manual override the geocoder must not touch).
	StartCoordsPinned bool
	EndCoordsPinned   bool
	// FlightResolved is true for a flight part whose schedule came from the
	// flight-data provider: its StartsAt/EndsAt are then real UTC instants,
	// never floating local times awaiting a zone.
	FlightResolved bool
	// TripID is the owning plan's trip, for payloads that mix trips (travel
	// history) and need to group parts by trip without another lookup.
	TripID int64
	// City and lowercase ISO 3166-1 alpha-2 country of each end, reverse
	// geocoded in the background from the coordinates. Blank when unknown.
	// PlacesResolved says the lookup has been done for the current
	// coordinates (a database trigger clears it when a coordinate moves).
	StartCity      string
	StartCountry   string
	EndCity        string
	EndCountry     string
	PlacesResolved bool
	Status         string // planned|confirmed|cancelled
	SupersedesID   *int64
	DismissedAt    *time.Time
	CreatedAt      time.Time
	UpdatedAt      time.Time
}

// EffectiveAt returns the time the front end sorts/renders a part by:
// COALESCE(actual, estimated, scheduled). For non-flight parts there are no
// estimated/actual times, so it is simply StartsAt; flight parts override via
// their detail (see EffectiveAt on FlightDetail). Kept as a helper so the rule
// lives in one place (mirrors flights.go's COALESCE).
func (p *PlanPart) EffectiveAt() time.Time { return p.StartsAt }

// FlightDetail is the flight-type satellite: the tracker-specific machinery
// (the three time pairs, the rich status enum, airframe ids, poll timestamps).
type FlightDetail struct {
	PlanPartID      int64
	Ident           string
	ICAO24          *string
	Callsign        *string
	ScheduledOut    time.Time
	ScheduledIn     time.Time
	EstimatedOut    *time.Time
	EstimatedIn     *time.Time
	ActualOut       *time.Time
	ActualIn        *time.Time
	OriginIATA      string
	DestIATA        string
	FlightStatus    string
	LastPolledAt    *time.Time
	LastResolvedAt  *time.Time
	OriginGate      string
	DestGate        string
	OriginTerminal  string
	DestTerminal    string
	AircraftType    string
	DestBaggageBelt string
	// Resolved is true when the route came from the flight-data provider, false
	// when it was entered manually / fell back to the email's own data. Gates
	// whether the origin/dest IATA are user-editable (editable only when false).
	Resolved bool
}

// Times is the flight's six provider and schedule times in the form the
// timing package resolves into per-end effective times.
func (d *FlightDetail) Times() timing.FlightTimes {
	return timing.FlightTimes{
		ScheduledOut: d.ScheduledOut,
		ScheduledIn:  d.ScheduledIn,
		EstimatedOut: d.EstimatedOut,
		EstimatedIn:  d.EstimatedIn,
		ActualOut:    d.ActualOut,
		ActualIn:     d.ActualIn,
	}
}

// HotelDetail is the hotel-type satellite. The actual check-in/out instants
// are the part's StartsAt / EndsAt; StandardCheckin/Checkout are local
// time-of-day hints for the smart-times calc.
type HotelDetail struct {
	PlanPartID   int64
	PropertyName string
	Address      string
	Phone        string
	RoomType     string
	// Kind describes what sort of accommodation this is (e.g. "Campsite",
	// "Caravan park", "Staying with friends"). Free text, '' when not stated,
	// in which case callers show the generic accommodation label.
	Kind             string
	Guests           *int
	StandardCheckin  *string // "HH:MM" local, nil → default
	StandardCheckout *string
}

// TrainDetail is the train-type satellite.
type TrainDetail struct {
	PlanPartID int64
	Operator   string
	ServiceNo  string
	Coach      string
	Seat       string
	Class      string
	Platform   string
}

// GroundDetail is the ground-transport satellite (pickup/dropoff).
type GroundDetail struct {
	PlanPartID int64
	Provider   string
	Phone      string
	Vehicle    string
	Driver     string
	Pax        *int
}

// DiningDetail is the dining-reservation satellite.
type DiningDetail struct {
	PlanPartID      int64
	PartySize       *int
	ReservationName string
	Phone           string
}

// ExcursionDetail is the excursion/activity satellite.
type ExcursionDetail struct {
	PlanPartID  int64
	Provider    string
	TicketCount *int
}

// IceCreamDetail is the ice-cream-stop satellite: a 0–5 star rating for the
// find plus a free-text note of what was ordered.
type IceCreamDetail struct {
	PlanPartID  int64
	Rating      int // 0–5 stars
	WhatOrdered string
}

// MeetingDetail is the meeting satellite (stand-ups, org sessions, committee
// calls…). Location can be a room, building address or a virtual call URL.
type MeetingDetail struct {
	PlanPartID int64
	Location   string
	Organiser  string
	Platform   string // e.g. "Zoom", "Google Meet", ""
}

// EventDetail is the event satellite: any ticketed or attended happening—
// conference talks, concerts, cinema, theatre, sports, etc.
type EventDetail struct {
	PlanPartID int64
	Performer  string // artist, speaker, act, presenter
	Category   string // e.g. "Concert", "Talk", "Cinema", "Theatre"
	VenueArea  string // stage, screen, room, track within the venue
	URL        string // event page / ticket link
}

// VehicleHireDetail is the vehicle-hire satellite: any self-drive rental
// (car, van, campervan, motorbike, bicycle, e-scooter). The dividing line
// against 'ground' is who drives: a taxi, shuttle or chauffeured transfer
// stays 'ground', whilst anything the traveller collects and returns
// themselves is 'vehicle_hire'. The excess and deposit amounts are nullable
// so "not stated" stays distinct from a genuine zero excess.
type VehicleHireDetail struct {
	PlanPartID      int64
	Category        string
	Vehicle         string
	Transmission    string
	FuelPolicy      string
	Mileage         string
	ExcessAmount    *float64
	ExcessCurrency  string
	DepositAmount   *float64
	DepositCurrency string
}

// ParkingDetail is the parking satellite: a booked car park. The part's
// start is when the car is left and its end when it is collected; the start
// address and coordinates are the car park itself. Every field is free text,
// with "" meaning not stated.
type ParkingDetail struct {
	PlanPartID   int64
	CarPark      string // e.g. "Long Stay 2"
	Operator     string
	Terminal     string
	Bay          string // level, zone or bay
	EntryCode    string // entry code or PIN
	Service      string // "Self-park" | "Meet and greet" | "Valet" | ""
	Registration string // the vehicle registration booked in
}

// CreatePlanPayload bundles a plan plus its parts and per-type details for an
// atomic insert. The detail slices are written according to Type.
type CreatePlanPayload struct {
	TripID          int64
	Type            string
	Title           string
	ConfirmationRef string
	TicketNumber    string
	Notes           string
	Source          string
	CostAmount      *float64
	CostCurrency    string
	SupplierName    string
	ContactEmail    string
	ContactPhone    string
	Website         string
	TripItUID       string // TripIt event UID for .ics imports (else ""); skips re-imported plans
	Links           []PlanLinkInput
	Parts           []CreatePlanPartPayload
}

// CreatePlanPartPayload is one part to insert under a plan, with at most one
// populated detail matching the plan's type.
type CreatePlanPartPayload struct {
	Seq      int
	StartsAt time.Time
	EndsAt   *time.Time
	StartTZ  string
	EndTZ    string
	// Zone sources (timing.Source values), required with every time: an empty
	// one is refused with ErrInvalidZone. The one exception is an end with no
	// time, no zone and no source, which is unknown.
	StartTZSource string
	EndTZSource   string
	StartLabel    string
	StartLat      *float64
	StartLon      *float64
	StartAddress  string
	EndLabel      string
	EndLat        *float64
	EndLon        *float64
	EndAddress    string
	// Coords pinned by the caller (a manual override the async geocoder must
	// not touch), mirroring PlanPart's StartCoordsPinned/EndCoordsPinned.
	StartCoordsPinned bool
	EndCoordsPinned   bool
	Status            string
	SupersedesID      *int64

	Flight      *FlightDetail
	Hotel       *HotelDetail
	Train       *TrainDetail
	Ground      *GroundDetail
	Dining      *DiningDetail
	Excursion   *ExcursionDetail
	IceCream    *IceCreamDetail
	Meeting     *MeetingDetail
	Event       *EventDetail
	VehicleHire *VehicleHireDetail
	Parking     *ParkingDetail
}

// UpdatePlanPayload carries the optionally-set fields of a plan edit. A nil
// pointer leaves that field unchanged (the COALESCE idiom shared with the
// other updaters); clearing cost_amount back to NULL is not supported, mirroring
// how ends_at can't be cleared via UpdatePlanPart.
type UpdatePlanPayload struct {
	Title           *string
	ConfirmationRef *string
	TicketNumber    *string
	Notes           *string
	CostAmount      *float64
	CostCurrency    *string
	SupplierName    *string
	ContactEmail    *string
	ContactPhone    *string
	Website         *string
	// Links, when non-nil, replaces the plan's links wholesale (an empty slice
	// clears them); nil leaves them alone.
	Links *[]PlanLinkInput
}

// UpdatePlanPartPayload carries the optionally-set fields of a part edit
// (time/place/status).
type UpdatePlanPartPayload struct {
	StartsAt *time.Time
	EndsAt   *time.Time
	StartTZ  *string
	EndTZ    *string
	// Zone sources: nil keeps the current source. A new zone needs its source
	// sent with it (ErrInvalidZone otherwise), except where a zone anchors a
	// floating end's digits, which confirms it.
	StartTZSource *string
	EndTZSource   *string
	StartLabel    *string
	StartLat      *float64
	StartLon      *float64
	StartAddress  *string
	EndLabel      *string
	EndLat        *float64
	EndLon        *float64
	EndAddress    *string
	Status        *string
	// Pin flags: nil leaves them unchanged, mirroring the COALESCE idiom.
	StartCoordsPinned *bool
	EndCoordsPinned   *bool
}

// IsEmpty reports whether the payload sets no fields (so an update would be a
// no-op and can be skipped).
func (p UpdatePlanPartPayload) IsEmpty() bool {
	return p.StartsAt == nil && p.EndsAt == nil && p.StartTZ == nil && p.EndTZ == nil &&
		p.StartLabel == nil && p.StartLat == nil && p.StartLon == nil && p.StartAddress == nil &&
		p.EndLabel == nil && p.EndLat == nil && p.EndLon == nil && p.EndAddress == nil &&
		p.Status == nil && p.StartCoordsPinned == nil && p.EndCoordsPinned == nil &&
		p.StartTZSource == nil && p.EndTZSource == nil
}

// ResolveSource validates a zone and its source. Every writer names the
// source explicitly, so an empty one is refused (ErrInvalidZone) rather than
// guessed from the zone, as is a source that contradicts the zone.
func ResolveSource(tz, src string) (string, error) {
	if tz != "" && !timing.ValidZone(tz) {
		return "", ErrInvalidZone
	}
	s := timing.Source(src)
	if !s.Valid() {
		return "", ErrInvalidZone
	}
	if (tz == "") != (s == timing.Unknown || s == timing.Floating) {
		return "", ErrInvalidZone
	}
	return src, nil
}

// resolveEndSource is ResolveSource for a part's end: an end with no time, no
// zone and no source is unknown rather than floating, since there is no
// wall-clock time for the digits to mean.
func resolveEndSource(hasEnd bool, tz, src string) (string, error) {
	if !hasEnd && tz == "" && src == "" {
		return string(timing.Unknown), nil
	}
	return ResolveSource(tz, src)
}

// tzEdit is one end's zone state for a partial update: the current zone and
// source, and the payload's optional new values.
type tzEdit struct {
	curTZ, curSrc string
	tz, src       *string
}

// set reports whether the payload touches this end's zone at all.
func (e tzEdit) set() bool { return e.tz != nil || e.src != nil }

// resolve returns the source to write, or nil to leave the column alone. A new
// zone with no source is refused rather than inheriting the old source. For
// the start pass hasEnd=true, so it resolves exactly as ResolveSource does.
func (e tzEdit) resolve(hasEnd bool) (*string, error) {
	if !e.set() {
		return nil, nil
	}
	tz, src := e.curTZ, e.curSrc
	if e.tz != nil {
		tz, src = *e.tz, ""
	}
	if e.src != nil {
		src = *e.src
	}
	out, err := resolveEndSource(hasEnd, tz, src)
	if err != nil {
		return nil, err
	}
	return &out, nil
}

// anchorFloating handles a new zone arriving without a new time for an end
// whose current time is floating. A non-empty zone anchors the floating digits
// there and confirms it, returning the instant to write; a zone that will not
// anchor is invalid, and is left for resolve to refuse. An empty zone keeps
// the end floating, whatever source the caller sent, since its digits are
// still wall-clock time. Any other end is untouched and nil is returned.
func (e *tzEdit) anchorFloating(cur time.Time) *time.Time {
	if e.tz == nil || e.curSrc != string(timing.Floating) {
		return nil
	}
	if *e.tz == "" {
		f := string(timing.Floating)
		e.src = &f
		return nil
	}
	at, ok := timing.Anchor(cur, *e.tz)
	if !ok {
		return nil // an invalid zone: resolve refuses it as before
	}
	c := string(timing.Confirmed)
	e.src = &c
	return &at
}

// ----- Plan CRUD -----

const planColumns = `id, trip_id, type, title, confirmation_ref, ticket_number, notes, source, cost_amount, cost_currency, supplier_name, contact_email, contact_phone, website, created_by, created_at, updated_at, share_all_friends`

func scanPlan(row pgx.Row) (*Plan, error) {
	var p Plan
	err := row.Scan(&p.ID, &p.TripID, &p.Type, &p.Title, &p.ConfirmationRef,
		&p.TicketNumber, &p.Notes, &p.Source, &p.CostAmount, &p.CostCurrency,
		&p.SupplierName, &p.ContactEmail, &p.ContactPhone, &p.Website,
		&p.CreatedBy, &p.CreatedAt, &p.UpdatedAt, &p.ShareAllFriends)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &p, nil
}

// CreatePlan inserts a plan, its parts, and the matching detail rows, all in
// one transaction. The detail satellite written per part is the one selected
// by the plan's Type — a CreatePlanPartPayload's other detail pointers are
// ignored.
func (s *Store) CreatePlan(ctx context.Context, in CreatePlanPayload, createdBy int64) (*Plan, error) {
	source := in.Source
	if source == "" {
		source = "manual"
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)

	// Serialize with trip-passenger materialisation (AddTripPassenger): take the
	// trip row lock before inserting so a new plan and a new trip passenger
	// can't cross and miss each other (issue #20).
	if _, err := tx.Exec(ctx, `SELECT 1 FROM trips WHERE id = $1 FOR UPDATE`, in.TripID); err != nil {
		return nil, err
	}

	p, err := scanPlan(tx.QueryRow(ctx, `
		INSERT INTO plans (trip_id, type, title, confirmation_ref, ticket_number, notes, source, cost_amount, cost_currency, supplier_name, contact_email, contact_phone, website, created_by, tripit_uid)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
		RETURNING `+planColumns,
		in.TripID, in.Type, in.Title, in.ConfirmationRef, in.TicketNumber, in.Notes,
		source, in.CostAmount, in.CostCurrency, in.SupplierName, in.ContactEmail,
		in.ContactPhone, in.Website, createdBy, in.TripItUID))
	if err != nil {
		return nil, err
	}
	for _, part := range in.Parts {
		if err := insertPartTx(ctx, tx, p.ID, in.Type, part); err != nil {
			return nil, err
		}
	}
	if err := replacePlanLinksTx(ctx, tx, p.ID, in.Links); err != nil {
		return nil, err
	}
	// A trip's trip-level passengers (issue #20) travel on every plan they may
	// see, so a new plan inherits them as (via_trip) passengers — skipping any
	// passenger the plan is already hidden from. A brand-new plan has no
	// visibility row, so all trip passengers qualify; SetPlanVisibility later
	// reconciles if the creator restricts it.
	if _, err := tx.Exec(ctx,
		`INSERT INTO plan_passengers (plan_id, user_id, via_trip)
		 SELECT $1, tp.user_id, true FROM trip_passengers tp
		  WHERE tp.trip_id = $2 AND plan_visible_to_member($1, tp.user_id)
		 ON CONFLICT (plan_id, user_id) DO NOTHING`, p.ID, in.TripID); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return p, nil
}

// PlanExistsByTripItUID reports whether the trip already has a plan imported
// from the given TripIt event UID — the dedupe check the .ics importer runs
// before committing each plan. uid must be non-empty.
func (s *Store) PlanExistsByTripItUID(ctx context.Context, tripID int64, uid string) (bool, error) {
	var exists bool
	err := s.pool.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM plans WHERE trip_id = $1 AND tripit_uid = $2)`,
		tripID, uid).Scan(&exists)
	return exists, err
}

// insertPartTx writes one plan_parts row and the single satellite row dictated
// by planType.
func insertPartTx(ctx context.Context, tx pgx.Tx, planID int64, planType string, in CreatePlanPartPayload) error {
	status := in.Status
	if status == "" {
		status = "planned"
	}
	startSrc, err := ResolveSource(in.StartTZ, in.StartTZSource)
	if err != nil {
		return err
	}
	endSrc, err := resolveEndSource(in.EndsAt != nil, in.EndTZ, in.EndTZSource)
	if err != nil {
		return err
	}
	var partID int64
	if err := tx.QueryRow(ctx, `
		INSERT INTO plan_parts (plan_id, seq, starts_at, ends_at, start_tz, end_tz,
			start_label, start_lat, start_lon, end_label, end_lat, end_lon,
			status, supersedes_id, start_address, end_address,
			start_coords_pinned, end_coords_pinned, start_tz_source, end_tz_source)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
		RETURNING id`,
		planID, in.Seq, in.StartsAt, in.EndsAt, in.StartTZ, in.EndTZ,
		in.StartLabel, in.StartLat, in.StartLon, in.EndLabel, in.EndLat, in.EndLon,
		status, in.SupersedesID, in.StartAddress, in.EndAddress,
		in.StartCoordsPinned, in.EndCoordsPinned, startSrc, endSrc).Scan(&partID); err != nil {
		return err
	}
	return insertDetailTx(ctx, tx, partID, planType, in)
}

func insertDetailTx(ctx context.Context, tx pgx.Tx, partID int64, planType string, in CreatePlanPartPayload) error {
	switch planType {
	case "flight":
		d := in.Flight
		if d == nil {
			d = &FlightDetail{}
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO flight_details (plan_part_id, ident, icao24, callsign,
				scheduled_out, scheduled_in, estimated_out, estimated_in,
				actual_out, actual_in, origin_iata, dest_iata, flight_status,
				last_polled_at, last_resolved_at, aircraft_type, resolved)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,COALESCE(NULLIF($13,''),'Scheduled'),$14,$15,NULLIF($16,''),$17)`,
			partID, d.Ident, d.ICAO24, d.Callsign, d.ScheduledOut, d.ScheduledIn,
			d.EstimatedOut, d.EstimatedIn, d.ActualOut, d.ActualIn,
			d.OriginIATA, d.DestIATA, d.FlightStatus, d.LastPolledAt, d.LastResolvedAt,
			d.AircraftType, d.Resolved)
		return err
	case "hotel":
		d := in.Hotel
		if d == nil {
			d = &HotelDetail{}
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO hotel_details (plan_part_id, property_name, address, phone,
				room_type, kind, guests, standard_checkin, standard_checkout)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
			partID, d.PropertyName, d.Address, d.Phone, d.RoomType, d.Kind, d.Guests,
			d.StandardCheckin, d.StandardCheckout)
		return err
	case "train":
		d := in.Train
		if d == nil {
			d = &TrainDetail{}
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO train_details (plan_part_id, operator, service_no, coach, seat, class, platform)
			VALUES ($1,$2,$3,$4,$5,$6,$7)`,
			partID, d.Operator, d.ServiceNo, d.Coach, d.Seat, d.Class, d.Platform)
		return err
	case "ground":
		d := in.Ground
		if d == nil {
			d = &GroundDetail{}
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO ground_details (plan_part_id, provider, phone, vehicle, driver, pax)
			VALUES ($1,$2,$3,$4,$5,$6)`,
			partID, d.Provider, d.Phone, d.Vehicle, d.Driver, d.Pax)
		return err
	case "dining":
		d := in.Dining
		if d == nil {
			d = &DiningDetail{}
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO dining_details (plan_part_id, party_size, reservation_name, phone)
			VALUES ($1,$2,$3,$4)`,
			partID, d.PartySize, d.ReservationName, d.Phone)
		return err
	case "excursion":
		d := in.Excursion
		if d == nil {
			d = &ExcursionDetail{}
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO excursion_details (plan_part_id, provider, ticket_count)
			VALUES ($1,$2,$3)`,
			partID, d.Provider, d.TicketCount)
		return err
	case "ice_cream":
		d := in.IceCream
		if d == nil {
			d = &IceCreamDetail{}
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO ice_cream_details (plan_part_id, rating, what_ordered)
			VALUES ($1,$2,$3)`,
			partID, d.Rating, d.WhatOrdered)
		return err
	case "meeting":
		d := in.Meeting
		if d == nil {
			d = &MeetingDetail{}
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO meeting_details (plan_part_id, location, organiser, platform)
			VALUES ($1,$2,$3,$4)`,
			partID, d.Location, d.Organiser, d.Platform)
		return err
	case "event":
		d := in.Event
		if d == nil {
			d = &EventDetail{}
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO event_details (plan_part_id, performer, category, venue_area, url)
			VALUES ($1,$2,$3,$4,$5)`,
			partID, d.Performer, d.Category, d.VenueArea, d.URL)
		return err
	case "vehicle_hire":
		d := in.VehicleHire
		if d == nil {
			d = &VehicleHireDetail{}
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO vehicle_hire_details (plan_part_id, category, vehicle,
				transmission, fuel_policy, mileage, excess_amount, excess_currency,
				deposit_amount, deposit_currency)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
			partID, d.Category, d.Vehicle, d.Transmission, d.FuelPolicy, d.Mileage,
			d.ExcessAmount, d.ExcessCurrency, d.DepositAmount, d.DepositCurrency)
		return err
	case "parking":
		d := in.Parking
		if d == nil {
			d = &ParkingDetail{}
		}
		_, err := tx.Exec(ctx, `
			INSERT INTO parking_details (plan_part_id, car_park, operator, terminal,
				bay, entry_code, service, registration)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
			partID, d.CarPark, d.Operator, d.Terminal, d.Bay, d.EntryCode,
			d.Service, d.Registration)
		return err
	default:
		return errors.New("unknown plan type: " + planType)
	}
}

// PlanByID returns a single plan by id.
func (s *Store) PlanByID(ctx context.Context, id int64) (*Plan, error) {
	return scanPlan(s.pool.QueryRow(ctx,
		`SELECT `+planColumns+` FROM plans WHERE id = $1`, id))
}

// TripCountryByPlan returns the lowercase ISO 3166-1 alpha-2 country code of the
// trip that owns the given plan, or "" when the plan is unknown or its trip has
// no country set. Used to bias ambiguous geocoding (e.g. a bare airport name) to
// the trip's country. ErrNotFound is returned only when the plan doesn't exist.
func (s *Store) TripCountryByPlan(ctx context.Context, planID int64) (string, error) {
	var code string
	err := s.pool.QueryRow(ctx,
		`SELECT t.country_code FROM plans pl JOIN trips t ON t.id = pl.trip_id WHERE pl.id = $1`,
		planID).Scan(&code)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", err
	}
	return code, nil
}

// PlansByTrip returns the plans in a trip, ordered by id.
func (s *Store) PlansByTrip(ctx context.Context, tripID int64) ([]*Plan, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT `+planColumns+` FROM plans WHERE trip_id = $1 ORDER BY id`, tripID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*Plan
	for rows.Next() {
		p, err := scanPlan(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// TripPartDwell pairs a live plan part's duration with its geocoded endpoint
// coordinates, for time-weighted trip-country derivation. Seconds is the part's
// span (ends_at − starts_at), or 0 when it's open-ended/instantaneous. Coords
// holds the part's geocoded endpoints (start then end where present), 0–2 of them.
// StartsAt and EndsAt are the span itself, so the time between one part and the
// next can be worked out; EndsAt is nil when it's open-ended. PlanType tells a
// journey with one end plotted from a stay at a single place.
type TripPartDwell struct {
	PlanType string
	Seconds  float64
	Coords   [][2]float64
	StartsAt time.Time
	EndsAt   *time.Time
}

// TripPartDwells returns the duration and geocoded endpoints of a trip's live
// (non-dismissed) plan parts. Used to derive the trip's country from where its
// plans actually spend time — a week-long hotel stay outweighs the brief
// transfers at either end — rather than from a freeform name. Ordered
// chronologically (earliest part first, id as a deterministic tie-break) so the
// derivation can find the trip's origin, measure the time between journeys and
// break weight ties toward the earliest part. Parking is left out: a car left
// at the home airport for a fortnight says nothing about where the trip went.
func (s *Store) TripPartDwells(ctx context.Context, tripID int64) ([]TripPartDwell, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT pl.type, part.starts_at, part.ends_at, part.start_lat, part.start_lon, part.end_lat, part.end_lon
		   FROM plan_parts part
		   JOIN plans pl ON pl.id = part.plan_id
		  WHERE pl.trip_id = $1 AND part.dismissed_at IS NULL
		    AND pl.type <> 'parking'
		  ORDER BY part.starts_at NULLS LAST, part.id`, tripID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []TripPartDwell
	for rows.Next() {
		var planType string
		var startsAt time.Time
		var endsAt *time.Time
		var sLat, sLon, eLat, eLon *float64
		if err := rows.Scan(&planType, &startsAt, &endsAt, &sLat, &sLon, &eLat, &eLon); err != nil {
			return nil, err
		}
		d := TripPartDwell{PlanType: planType, StartsAt: startsAt, EndsAt: endsAt}
		if endsAt != nil {
			if sec := endsAt.Sub(startsAt).Seconds(); sec > 0 {
				d.Seconds = sec
			}
		}
		if sLat != nil && sLon != nil {
			d.Coords = append(d.Coords, [2]float64{*sLat, *sLon})
		}
		if eLat != nil && eLon != nil {
			d.Coords = append(d.Coords, [2]float64{*eLat, *eLon})
		}
		if len(d.Coords) > 0 {
			out = append(out, d)
		}
	}
	return out, rows.Err()
}

// UpdatePlan applies the supplied fields to a plan.
func (s *Store) UpdatePlan(ctx context.Context, id int64, in UpdatePlanPayload) (*Plan, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	p, err := scanPlan(tx.QueryRow(ctx, `
		UPDATE plans SET
			title            = COALESCE($2, title),
			confirmation_ref = COALESCE($3, confirmation_ref),
			ticket_number    = COALESCE($4, ticket_number),
			notes            = COALESCE($5, notes),
			cost_amount      = COALESCE($6, cost_amount),
			cost_currency    = COALESCE($7, cost_currency),
			supplier_name    = COALESCE($8, supplier_name),
			contact_email    = COALESCE($9, contact_email),
			contact_phone    = COALESCE($10, contact_phone),
			website          = COALESCE($11, website),
			updated_at       = NOW()
		WHERE id = $1
		RETURNING `+planColumns,
		id, in.Title, in.ConfirmationRef, in.TicketNumber, in.Notes, in.CostAmount, in.CostCurrency,
		in.SupplierName, in.ContactEmail, in.ContactPhone, in.Website))
	if err != nil {
		return nil, err
	}
	if in.Links != nil {
		if err := replacePlanLinksTx(ctx, tx, id, *in.Links); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return p, nil
}

// DeletePlan removes a plan and its parts/details (cascade).
func (s *Store) DeletePlan(ctx context.Context, id int64) error {
	tag, err := s.pool.Exec(ctx, `DELETE FROM plans WHERE id = $1`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// MovePlan reassigns a plan (and, by FK, its parts/passengers/visibility) to
// another trip. Only the plans.trip_id changes; the parts, plan_passengers and
// plan_visibility rows reference the plan, so they travel with it implicitly.
// Visibility is thereafter evaluated against the destination trip's membership
// by the §4 predicate — any passenger or visibility-member who isn't on the new
// trip simply goes inert (the predicate's trip_members gate fails first).
// The plan's flight alerts and notifications also carry a trip id, so they are
// repointed too: their inbox links then open the trip the plan now lives in,
// and deleting the old trip no longer takes them with it.
func (s *Store) MovePlan(ctx context.Context, planID, destTripID int64) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	moved, err := movePlansTx(ctx, tx, `id = $1`, planID, destTripID)
	if err != nil {
		return err
	}
	if moved == 0 {
		return ErrNotFound
	}
	return tx.Commit(ctx)
}

// MergeTripPlans moves every plan in srcTripID into destTripID, as MovePlan
// does for one plan, and when deleteSource is set deletes the (now empty)
// source trip, all in one transaction (issue #175). It returns the number of
// plans moved. ErrNotFound means either trip does not exist.
func (s *Store) MergeTripPlans(ctx context.Context, srcTripID, destTripID int64, deleteSource bool) (int, error) {
	if srcTripID == destTripID {
		return 0, errors.New("cannot merge a trip into itself")
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback(ctx)
	// Lock both trip rows in one id-ordered query, so a concurrent edit or
	// delete of either waits for the merge, and two opposite merges (A into B
	// and B into A) can't deadlock by taking the locks in opposite order.
	rows, err := tx.Query(ctx,
		`SELECT id FROM trips WHERE id IN ($1, $2) ORDER BY id FOR UPDATE`, srcTripID, destTripID)
	if err != nil {
		return 0, err
	}
	locked, err := pgx.CollectRows(rows, pgx.RowTo[int64])
	if err != nil {
		return 0, err
	}
	if len(locked) != 2 {
		return 0, ErrNotFound
	}
	moved, err := movePlansTx(ctx, tx, `trip_id = $1`, srcTripID, destTripID)
	if err != nil {
		return 0, err
	}
	if deleteSource {
		if _, err := tx.Exec(ctx, `DELETE FROM trips WHERE id = $1`, srcTripID); err != nil {
			return 0, err
		}
	}
	return int(moved), tx.Commit(ctx)
}

// movePlansTx sets trip_id to destTripID on the plans matching where (a
// predicate on plans whose only parameter, $1, is arg) and repoints their
// flight alerts and notifications at the destination trip. It returns the
// number of plans moved.
func movePlansTx(ctx context.Context, tx pgx.Tx, where string, arg, destTripID int64) (int64, error) {
	rows, err := tx.Query(ctx,
		`UPDATE plans SET trip_id = $2, updated_at = NOW() WHERE `+where+` RETURNING id`,
		arg, destTripID)
	if err != nil {
		return 0, err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[int64])
	if err != nil {
		return 0, err
	}
	if len(ids) == 0 {
		return 0, nil
	}
	if _, err := tx.Exec(ctx,
		`UPDATE flight_alerts SET trip_id = $2 WHERE plan_id = ANY($1)`, ids, destTripID); err != nil {
		return 0, err
	}
	if _, err := tx.Exec(ctx,
		`UPDATE notifications SET trip_id = $2 WHERE plan_id = ANY($1)`, ids, destTripID); err != nil {
		return 0, err
	}
	return int64(len(ids)), nil
}

// LinkableType reports whether a plan type may hold a multi-leg booking that can
// be linked or split (flights, trains and ground transport have
// outbound/return/connection legs). Other types are single-venue and are
// excluded from link/split.
func LinkableType(t string) bool { return t == "flight" || t == "train" || t == "ground" }

// LinkPlans folds the absorbed plans' parts into the primary plan, making one
// multi-part booking (issue #12). All plans must be in the same trip and share
// one link/split-eligible type (flight|train). The primary's title,
// confirmation_ref, notes, passengers and visibility win — the absorbed plans
// are deleted. Per-type details and live tracking (positions) travel with each
// part automatically (they key on plan_part_id); flight_alerts.plan_id is
// repointed first so deleting the absorbed plans leaves no dangling reference.
func (s *Store) LinkPlans(ctx context.Context, primaryID int64, absorbIDs []int64) error {
	if len(absorbIDs) == 0 {
		return errors.New("no plans to link")
	}
	for _, id := range absorbIDs {
		if id == primaryID {
			return errors.New("cannot link a plan to itself")
		}
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	// Lock every involved plan row in one id-ordered query, so two concurrent
	// inverse link requests (A absorbs B vs B absorbs A) can't deadlock by taking
	// the row locks in opposite order.
	type planRow struct {
		tripID int64
		typ    string
	}
	ids := append([]int64{primaryID}, absorbIDs...)
	rows, err := tx.Query(ctx,
		`SELECT id, trip_id, type FROM plans WHERE id = ANY($1) ORDER BY id FOR UPDATE`, ids)
	if err != nil {
		return err
	}
	byID := map[int64]planRow{}
	for rows.Next() {
		var id, tripID int64
		var typ string
		if err := rows.Scan(&id, &tripID, &typ); err != nil {
			rows.Close()
			return err
		}
		byID[id] = planRow{tripID: tripID, typ: typ}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	primary, ok := byID[primaryID]
	if !ok {
		return ErrNotFound
	}
	if !LinkableType(primary.typ) {
		return fmt.Errorf("plan type %q cannot be linked", primary.typ)
	}
	// Validate every absorbed plan: it exists, is in the same trip, same type.
	for _, id := range absorbIDs {
		a, ok := byID[id]
		if !ok {
			return ErrNotFound
		}
		if a.tripID != primary.tripID {
			return fmt.Errorf("plan %d is not in the same trip", id)
		}
		if a.typ != primary.typ {
			return fmt.Errorf("plan %d has type %q, not %q", id, a.typ, primary.typ)
		}
	}
	// Repoint alerts (they carry plan_id with no FK) before re-parenting parts
	// and deleting the now-empty absorbed plans.
	if _, err := tx.Exec(ctx,
		`UPDATE flight_alerts SET plan_id = $1 WHERE plan_id = ANY($2)`, primaryID, absorbIDs); err != nil {
		return err
	}
	// Keep the absorbed plans' links (tickets, issue #109) rather than letting
	// them cascade away, appending them after the primary's own in their
	// original order.
	if _, err := tx.Exec(ctx, `
		UPDATE plan_links l SET plan_id = $1, position = m.base + m.rn
		  FROM (SELECT pl.id,
		               ROW_NUMBER() OVER (ORDER BY array_position($2::bigint[], pl.plan_id), pl.position, pl.id) AS rn,
		               (SELECT COALESCE(MAX(position), -1) FROM plan_links WHERE plan_id = $1) AS base
		          FROM plan_links pl WHERE pl.plan_id = ANY($2)) m
		 WHERE l.id = m.id`, primaryID, absorbIDs); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx,
		`UPDATE plan_parts SET plan_id = $1, updated_at = NOW() WHERE plan_id = ANY($2)`, primaryID, absorbIDs); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM plans WHERE id = ANY($1)`, absorbIDs); err != nil {
		return err
	}
	if err := resequencePartsTx(ctx, tx, primaryID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE plans SET updated_at = NOW() WHERE id = $1`, primaryID); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// SplitPlanPart moves one part out of its plan into a brand-new plan in the same
// trip, so a mis-grouped booking can be separated (issue #12). The new plan
// copies the parent's type, source, title, confirmation_ref, ticket_number,
// cost and notes, and —
// crucially — its passengers and visibility, so the split-out leg keeps the exact
// same audience (a split must never widen privacy). Returns the new and parent
// plan ids. Returns ErrNotSplittable when the plan has one or zero live parts
// (nothing to split) or its type is not link/split-eligible.
func (s *Store) SplitPlanPart(ctx context.Context, partID int64) (newPlanID, parentPlanID int64, err error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return 0, 0, err
	}
	defer tx.Rollback(ctx)

	var parent Plan
	err = tx.QueryRow(ctx, `
		SELECT pl.id, pl.trip_id, pl.type, pl.title, pl.confirmation_ref,
		       pl.ticket_number, pl.notes, pl.source, pl.cost_amount, pl.cost_currency,
		       pl.supplier_name, pl.contact_email, pl.contact_phone, pl.website,
		       pl.created_by, pl.created_at, pl.updated_at, pl.share_all_friends
		FROM plan_parts part
		JOIN plans pl ON pl.id = part.plan_id
		WHERE part.id = $1
		FOR UPDATE OF pl`, partID).Scan(
		&parent.ID, &parent.TripID, &parent.Type, &parent.Title, &parent.ConfirmationRef,
		&parent.TicketNumber, &parent.Notes, &parent.Source, &parent.CostAmount, &parent.CostCurrency,
		&parent.SupplierName, &parent.ContactEmail, &parent.ContactPhone, &parent.Website,
		&parent.CreatedBy, &parent.CreatedAt, &parent.UpdatedAt, &parent.ShareAllFriends)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, 0, ErrNotFound
	}
	if err != nil {
		return 0, 0, err
	}
	if !LinkableType(parent.Type) {
		return 0, 0, ErrNotSplittable
	}
	var liveCount int
	if err := tx.QueryRow(ctx,
		`SELECT COUNT(*) FROM plan_parts WHERE plan_id = $1 AND dismissed_at IS NULL`,
		parent.ID).Scan(&liveCount); err != nil {
		return 0, 0, err
	}
	if liveCount <= 1 {
		return 0, 0, ErrNotSplittable
	}
	// New plan inherits the parent's identity fields (a copy — the user edits the
	// split-out booking afterward).
	if err := tx.QueryRow(ctx, `
		INSERT INTO plans (trip_id, type, title, confirmation_ref, ticket_number, notes, source, cost_amount, cost_currency, supplier_name, contact_email, contact_phone, website, created_by)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING id`,
		parent.TripID, parent.Type, parent.Title, parent.ConfirmationRef, parent.TicketNumber,
		parent.Notes, parent.Source, parent.CostAmount, parent.CostCurrency,
		parent.SupplierName, parent.ContactEmail, parent.ContactPhone, parent.Website,
		parent.CreatedBy).Scan(&newPlanID); err != nil {
		return 0, 0, err
	}
	// Copy visibility (mode + members) BEFORE passengers so the new plan's
	// audience exactly matches the parent's — never widening it.
	if _, err := tx.Exec(ctx,
		`INSERT INTO plan_visibility (plan_id, mode)
		 SELECT $1, mode FROM plan_visibility WHERE plan_id = $2`, newPlanID, parent.ID); err != nil {
		return 0, 0, err
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO plan_visibility_members (plan_id, user_id)
		 SELECT $1, user_id FROM plan_visibility_members WHERE plan_id = $2`, newPlanID, parent.ID); err != nil {
		return 0, 0, err
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO plan_passengers (plan_id, user_id, via_trip, added_at)
		 SELECT $1, user_id, via_trip, added_at FROM plan_passengers WHERE plan_id = $2`, newPlanID, parent.ID); err != nil {
		return 0, 0, err
	}
	// Move the part and its alerts onto the new plan.
	if _, err := tx.Exec(ctx,
		`UPDATE flight_alerts SET plan_id = $1 WHERE plan_part_id = $2`, newPlanID, partID); err != nil {
		return 0, 0, err
	}
	if _, err := tx.Exec(ctx,
		`UPDATE plan_parts SET plan_id = $1, updated_at = NOW() WHERE id = $2`, newPlanID, partID); err != nil {
		return 0, 0, err
	}
	if err := resequencePartsTx(ctx, tx, parent.ID); err != nil {
		return 0, 0, err
	}
	if err := resequencePartsTx(ctx, tx, newPlanID); err != nil {
		return 0, 0, err
	}
	if err := tx.Commit(ctx); err != nil {
		return 0, 0, err
	}
	return newPlanID, parent.ID, nil
}

// resequencePartsTx renumbers a plan's parts seq=0..n by start time so a freshly
// merged or split plan reads in chronological order. Dismissed parts keep their
// rows but sort after the live ones.
func resequencePartsTx(ctx context.Context, tx pgx.Tx, planID int64) error {
	_, err := tx.Exec(ctx, `
		WITH ordered AS (
			SELECT id, ROW_NUMBER() OVER (
				ORDER BY (dismissed_at IS NOT NULL), starts_at, id) - 1 AS rn
			FROM plan_parts WHERE plan_id = $1)
		UPDATE plan_parts p SET seq = o.rn
		FROM ordered o WHERE p.id = o.id AND p.seq <> o.rn`, planID)
	return err
}

// ----- Plan parts -----

const planPartColumns = `part.id, part.plan_id, pl.type, part.seq, part.starts_at,
	part.ends_at, part.start_tz, part.end_tz, part.start_label, part.start_lat,
	part.start_lon, part.end_label, part.end_lat, part.end_lon, part.status,
	part.supersedes_id, part.dismissed_at, part.created_at, part.updated_at,
	part.start_address, part.end_address, part.start_coords_pinned, part.end_coords_pinned,
	COALESCE((SELECT fd.resolved FROM flight_details fd WHERE fd.plan_part_id = part.id), false),
	part.start_tz_source, part.end_tz_source, pl.trip_id,
	part.start_city, part.start_country, part.end_city, part.end_country,
	part.places_resolved`

func scanPart(row pgx.Row) (*PlanPart, error) {
	var p PlanPart
	err := row.Scan(&p.ID, &p.PlanID, &p.Type, &p.Seq, &p.StartsAt,
		&p.EndsAt, &p.StartTZ, &p.EndTZ, &p.StartLabel, &p.StartLat,
		&p.StartLon, &p.EndLabel, &p.EndLat, &p.EndLon, &p.Status,
		&p.SupersedesID, &p.DismissedAt, &p.CreatedAt, &p.UpdatedAt,
		&p.StartAddress, &p.EndAddress, &p.StartCoordsPinned, &p.EndCoordsPinned,
		&p.FlightResolved, &p.StartTZSource, &p.EndTZSource, &p.TripID,
		&p.StartCity, &p.StartCountry, &p.EndCity, &p.EndCountry,
		&p.PlacesResolved)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &p, nil
}

// PartsByPlan returns the parts of a plan, ordered by seq then start.
func (s *Store) PartsByPlan(ctx context.Context, planID int64) ([]*PlanPart, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT `+planPartColumns+`
		FROM plan_parts part
		JOIN plans pl ON pl.id = part.plan_id
		WHERE part.plan_id = $1
		ORDER BY part.seq, part.starts_at`, planID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*PlanPart
	for rows.Next() {
		p, err := scanPart(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// PartsNeedingTZ returns non-dismissed parts that have a coordinate but an end
// whose zone source is still floating or unknown: the candidates for anchoring
// rows ingested before coordinate-based tz resolution existed. A flight with
// a floating or unknown end is a candidate with or without coordinates, since
// its zone can come from its airport code.
func (s *Store) PartsNeedingTZ(ctx context.Context) ([]*PlanPart, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT `+planPartColumns+`
		FROM plan_parts part
		JOIN plans pl ON pl.id = part.plan_id
		WHERE part.dismissed_at IS NULL
		  AND ((part.start_tz_source IN ('floating','unknown') AND part.start_lat IS NOT NULL)
		    OR (part.end_tz_source IN ('floating','unknown') AND part.ends_at IS NOT NULL
		        AND (part.end_lat IS NOT NULL OR part.start_lat IS NOT NULL))
		    OR (pl.type = 'flight' AND (part.start_tz_source IN ('floating','unknown')
		        OR (part.end_tz_source IN ('floating','unknown') AND part.ends_at IS NOT NULL))))
		ORDER BY part.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*PlanPart
	for rows.Next() {
		p, err := scanPart(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// PlanIDsNeedingGeocode returns the distinct plan ids that have at least one
// non-dismissed, non-flight part with a free-text address OR a place label but
// no coordinates — i.e. parts that could be plotted on the map once geocoded.
// Used by the startup backfill to fill plans ingested before geocoding existed
// (or while it was unavailable). The label is included because a transfer's
// airport endpoint often arrives as a bare name ("Alicante Airport") with no
// address — without it those endpoints would never be backfilled — and so is a
// train or ground station name, which resolves to its city. Flights are
// excluded: their IATA-code labels are located via the airport table / poller.
// A hotel whose address is only in its hotel_details (calendar-feed imports
// from before July 2026) is included too, since geocode.PlanParts falls back
// to that address. Idempotent: once a part has coordinates it stops matching;
// a part whose address never resolves is retried on each startup, as any
// unresolvable address already is.
func (s *Store) PlanIDsNeedingGeocode(ctx context.Context) ([]int64, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT DISTINCT part.plan_id
		FROM plan_parts part
		JOIN plans pl ON pl.id = part.plan_id
		WHERE part.dismissed_at IS NULL
		  AND pl.type <> 'flight'
		  AND ((part.start_lat IS NULL AND (part.start_address <> ''
		        OR part.start_label ILIKE '%airport%' OR part.start_label ILIKE '%terminal%'
		        OR (pl.type IN ('train', 'ground') AND part.start_label <> '')
		        OR (pl.type = 'hotel' AND EXISTS (
		              SELECT 1 FROM hotel_details hd
		              WHERE hd.plan_part_id = part.id AND hd.address <> ''))))
		    OR (part.end_lat IS NULL AND (part.end_address <> ''
		        OR part.end_label ILIKE '%airport%' OR part.end_label ILIKE '%terminal%'
		        OR (pl.type IN ('train', 'ground') AND part.end_label <> ''))))
		ORDER BY part.plan_id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// PlanPartByID returns a single part by id (with its owning plan's type).
func (s *Store) PlanPartByID(ctx context.Context, id int64) (*PlanPart, error) {
	return scanPart(s.pool.QueryRow(ctx, `
		SELECT `+planPartColumns+`
		FROM plan_parts part
		JOIN plans pl ON pl.id = part.plan_id
		WHERE part.id = $1`, id))
}

// PlanIDForPart returns the plan id (and trip id) owning a part, for
// authorization. Returns ErrNotFound when the part doesn't exist.
func (s *Store) PlanIDForPart(ctx context.Context, partID int64) (planID, tripID int64, err error) {
	err = s.pool.QueryRow(ctx, `
		SELECT pl.id, pl.trip_id
		FROM plan_parts part
		JOIN plans pl ON pl.id = part.plan_id
		WHERE part.id = $1`, partID).Scan(&planID, &tripID)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, 0, ErrNotFound
	}
	return planID, tripID, err
}

// UpdatePlanPart applies the supplied fields to a part (time/place/status).
// Zone sources are validated against the resulting zones (ErrInvalidZone); the
// current part is only read when the edit touches a zone or its source.
func (s *Store) UpdatePlanPart(ctx context.Context, id int64, in UpdatePlanPartPayload) (*PlanPart, error) {
	start := tzEdit{tz: in.StartTZ, src: in.StartTZSource}
	end := tzEdit{tz: in.EndTZ, src: in.EndTZSource}
	hasEnd := in.EndsAt != nil
	startsAt, endsAt := in.StartsAt, in.EndsAt
	if start.set() || end.set() {
		cur, err := s.PlanPartByID(ctx, id)
		if err != nil {
			return nil, err
		}
		start.curTZ, start.curSrc = cur.StartTZ, cur.StartTZSource
		end.curTZ, end.curSrc = cur.EndTZ, cur.EndTZSource
		hasEnd = hasEnd || cur.EndsAt != nil
		// A zone with no new time on a floating end anchors the stored
		// wall-clock digits there, as UpdateFlightPartRoute does, rather
		// than relabelling them as a true instant.
		if startsAt == nil {
			startsAt = start.anchorFloating(cur.StartsAt)
		}
		if endsAt == nil && cur.EndsAt != nil {
			endsAt = end.anchorFloating(*cur.EndsAt)
		}
	}
	startSrc, err := start.resolve(true)
	if err != nil {
		return nil, err
	}
	endSrc, err := end.resolve(hasEnd)
	if err != nil {
		return nil, err
	}
	tag, err := s.pool.Exec(ctx, `
		UPDATE plan_parts SET
			starts_at   = COALESCE($2, starts_at),
			ends_at     = CASE WHEN $3::boolean THEN $4 ELSE ends_at END,
			start_tz    = COALESCE($5, start_tz),
			end_tz      = COALESCE($6, end_tz),
			start_label = COALESCE($7, start_label),
			start_lat   = CASE WHEN $8::boolean THEN $9 ELSE start_lat END,
			start_lon   = CASE WHEN $10::boolean THEN $11 ELSE start_lon END,
			end_label   = COALESCE($12, end_label),
			end_lat     = CASE WHEN $13::boolean THEN $14 ELSE end_lat END,
			end_lon     = CASE WHEN $15::boolean THEN $16 ELSE end_lon END,
			status        = COALESCE($17, status),
			start_address = COALESCE($18, start_address),
			end_address   = COALESCE($19, end_address),
			start_coords_pinned = COALESCE($20, start_coords_pinned),
			end_coords_pinned   = COALESCE($21, end_coords_pinned),
			start_tz_source     = COALESCE($22, start_tz_source),
			end_tz_source       = COALESCE($23, end_tz_source),
			updated_at  = NOW()
		WHERE id = $1`,
		id, startsAt,
		endsAt != nil, endsAt,
		in.StartTZ, in.EndTZ, in.StartLabel,
		in.StartLat != nil, in.StartLat,
		in.StartLon != nil, in.StartLon,
		in.EndLabel,
		in.EndLat != nil, in.EndLat,
		in.EndLon != nil, in.EndLon,
		in.Status, in.StartAddress, in.EndAddress,
		in.StartCoordsPinned, in.EndCoordsPinned, startSrc, endSrc)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, ErrNotFound
	}
	return s.PlanPartByID(ctx, id)
}

// FlightRouteUpdate carries a flight part's route/identity edit, spanning the
// flight_details satellite (ident, route, schedule, airframe, resolved) and the
// owning plan_part's display columns (labels, timezones, start/end instants,
// coordinates). A nil pointer leaves that column unchanged. It is written by the
// flight-edit handler in two shapes: after a successful re-resolve (a
// provider-authoritative overwrite, Resolved=true) or a manual IATA correction
// on an unresolved flight (Resolved stays false, coords recomputed/cleared).
type FlightRouteUpdate struct {
	// flight_details
	Ident          *string
	OriginIATA     *string
	DestIATA       *string
	ScheduledOut   *time.Time
	ScheduledIn    *time.Time
	ICAO24         *string
	Callsign       *string
	OriginGate     *string
	DestGate       *string
	OriginTerminal *string
	DestTerminal   *string
	AircraftType   *string
	Resolved       *bool

	// plan_parts display
	StartLabel *string
	EndLabel   *string
	StartTZ    *string
	EndTZ      *string
	StartsAt   *time.Time
	EndsAt     *time.Time
	// Zone sources, resolved as UpdatePlanPartPayload's are.
	StartTZSource *string
	EndTZSource   *string

	// Coordinates: set when both lat+lon are non-nil; ClearStartCoords /
	// ClearEndCoords force the columns to NULL (a manual off-table edit whose
	// new airport has no known coordinates). Leave all nil/false to keep them.
	StartLat, StartLon *float64
	ClearStartCoords   bool
	EndLat, EndLon     *float64
	ClearEndCoords     bool
}

// coordOp folds a (lat, lon, clear) triple into the CASE selector the SQL uses:
// 0 = leave, 1 = set to the supplied value, 2 = set NULL. The actual value is
// passed separately (via derefF) at the call site.
func coordOp(lat, lon *float64, clear bool) int {
	switch {
	case clear:
		return 2
	case lat != nil && lon != nil:
		return 1
	default:
		return 0
	}
}

func derefF(p *float64) float64 {
	if p == nil {
		return 0
	}
	return *p
}

// UpdateFlightPartRoute applies a flight route/identity edit across the
// flight_details satellite and the owning plan_part, in one transaction.
func (s *Store) UpdateFlightPartRoute(ctx context.Context, partID int64, in FlightRouteUpdate) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck // best-effort rollback on early return

	tag, err := tx.Exec(ctx, `
		UPDATE flight_details SET
			ident           = COALESCE($2, ident),
			origin_iata     = COALESCE($3, origin_iata),
			dest_iata       = COALESCE($4, dest_iata),
			scheduled_out   = COALESCE($5, scheduled_out),
			scheduled_in    = COALESCE($6, scheduled_in),
			icao24          = COALESCE($7, icao24),
			callsign        = COALESCE($8, callsign),
			origin_gate     = COALESCE($9, origin_gate),
			dest_gate       = COALESCE($10, dest_gate),
			origin_terminal = COALESCE($11, origin_terminal),
			dest_terminal   = COALESCE($12, dest_terminal),
			aircraft_type   = COALESCE($13, aircraft_type),
			resolved        = COALESCE($14::boolean, resolved)
		WHERE plan_part_id = $1`,
		partID, in.Ident, in.OriginIATA, in.DestIATA, in.ScheduledOut, in.ScheduledIn,
		in.ICAO24, in.Callsign, in.OriginGate, in.DestGate, in.OriginTerminal,
		in.DestTerminal, in.AircraftType, in.Resolved)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}

	start := tzEdit{tz: in.StartTZ, src: in.StartTZSource}
	end := tzEdit{tz: in.EndTZ, src: in.EndTZSource}
	var curStartsAt time.Time
	var curEndsAt *time.Time
	if err := tx.QueryRow(ctx, `
		SELECT start_tz, start_tz_source, end_tz, end_tz_source, starts_at, ends_at
		FROM plan_parts WHERE id = $1 FOR UPDATE`, partID).Scan(
		&start.curTZ, &start.curSrc, &end.curTZ, &end.curSrc, &curStartsAt, &curEndsAt); err != nil {
		return err
	}
	// An end the update gives a zone but no time keeps its current instant,
	// which for a floating end is wall-clock digits rather than a true instant
	// (a provider resolve with no departure or arrival time, say).
	startsAt, endsAt := in.StartsAt, in.EndsAt
	if startsAt == nil {
		startsAt = start.anchorFloating(curStartsAt)
	}
	if endsAt == nil && curEndsAt != nil {
		endsAt = end.anchorFloating(*curEndsAt)
	}
	startSrc, err := start.resolve(true)
	if err != nil {
		return err
	}
	endSrc, err := end.resolve(in.EndsAt != nil || curEndsAt != nil)
	if err != nil {
		return err
	}

	startOp := coordOp(in.StartLat, in.StartLon, in.ClearStartCoords)
	endOp := coordOp(in.EndLat, in.EndLon, in.ClearEndCoords)
	if _, err := tx.Exec(ctx, `
		UPDATE plan_parts SET
			start_label = COALESCE($2, start_label),
			end_label   = COALESCE($3, end_label),
			start_tz    = COALESCE($4, start_tz),
			end_tz      = COALESCE($5, end_tz),
			starts_at   = COALESCE($6, starts_at),
			ends_at     = CASE WHEN $7::boolean THEN $8 ELSE ends_at END,
			start_lat   = CASE $9::int WHEN 1 THEN $10 WHEN 2 THEN NULL ELSE start_lat END,
			start_lon   = CASE $9::int WHEN 1 THEN $11 WHEN 2 THEN NULL ELSE start_lon END,
			end_lat     = CASE $12::int WHEN 1 THEN $13 WHEN 2 THEN NULL ELSE end_lat END,
			end_lon     = CASE $12::int WHEN 1 THEN $14 WHEN 2 THEN NULL ELSE end_lon END,
			start_tz_source = COALESCE($15, start_tz_source),
			end_tz_source   = COALESCE($16, end_tz_source),
			updated_at  = NOW()
		WHERE id = $1`,
		partID, in.StartLabel, in.EndLabel, start.tz, end.tz, startsAt,
		endsAt != nil, endsAt,
		startOp, derefF(in.StartLat), derefF(in.StartLon),
		endOp, derefF(in.EndLat), derefF(in.EndLon), startSrc, endSrc); err != nil {
		return err
	}

	// flight_details holds the same floating digits, and the poller reads
	// scheduled_out/scheduled_in as true instants, so an anchored end carries
	// its schedule field with it unless the caller sent one. Only a field that
	// still holds the old digits moves. A departure-only schedule stores
	// scheduled_in equal to scheduled_out, so it follows the departure.
	var schedOut, schedIn *time.Time
	if in.StartsAt == nil && in.ScheduledOut == nil {
		schedOut = startsAt
	}
	if in.EndsAt == nil && in.ScheduledIn == nil {
		schedIn = endsAt
	}
	if schedOut != nil || schedIn != nil {
		if _, err := tx.Exec(ctx, `
			UPDATE flight_details SET
				scheduled_out = CASE WHEN $2::timestamptz IS NOT NULL AND scheduled_out = $3
					THEN $2 ELSE scheduled_out END,
				scheduled_in = CASE
					WHEN $4::timestamptz IS NOT NULL AND scheduled_in = $5::timestamptz THEN $4
					WHEN $2::timestamptz IS NOT NULL AND $5::timestamptz IS NULL AND scheduled_in = $3 THEN $2
					ELSE scheduled_in END
			WHERE plan_part_id = $1`,
			partID, schedOut, curStartsAt, schedIn, curEndsAt); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

// DismissPlanPart stamps dismissed_at so a superseded part drops off the
// timeline.
func (s *Store) DismissPlanPart(ctx context.Context, id int64) error {
	tag, err := s.pool.Exec(ctx,
		`UPDATE plan_parts SET dismissed_at = NOW(), updated_at = NOW() WHERE id = $1`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// ----- Per-type detail loaders -----

// FlightPartRow is the minimal flight identity the one-time relabel backfill
// needs to re-resolve a part.
type FlightPartRow struct {
	PartID       int64
	Ident        string
	ScheduledOut time.Time
	OriginIATA   string
	DestIATA     string
}

// ListUnresolvedFlightParts returns the live (non-dismissed) flight parts whose
// route has not yet been confirmed by the provider (resolved = false), oldest
// first. The relabel backfill walks these; because it only returns unresolved
// rows, a re-run resumes where an earlier (quota-stopped) run left off.
func (s *Store) ListUnresolvedFlightParts(ctx context.Context) ([]FlightPartRow, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT fd.plan_part_id, fd.ident, fd.scheduled_out, fd.origin_iata, fd.dest_iata
		FROM flight_details fd
		JOIN plan_parts pp ON pp.id = fd.plan_part_id
		WHERE fd.resolved = false AND pp.dismissed_at IS NULL
		ORDER BY fd.scheduled_out`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []FlightPartRow
	for rows.Next() {
		var r FlightPartRow
		if err := rows.Scan(&r.PartID, &r.Ident, &r.ScheduledOut, &r.OriginIATA, &r.DestIATA); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// FlightDetailFor loads the flight satellite for a part, or (nil, nil) if none.
func (s *Store) FlightDetailFor(ctx context.Context, partID int64) (*FlightDetail, error) {
	var d FlightDetail
	err := scanFlightDetail(s.pool.QueryRow(ctx,
		`SELECT `+flightDetailCols+` FROM flight_details WHERE plan_part_id = $1`, partID), &d)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil //nolint:nilnil // genuine "no satellite"
	}
	if err != nil {
		return nil, err
	}
	return &d, nil
}

const flightDetailCols = `plan_part_id, ident, icao24, callsign, scheduled_out, scheduled_in,
	estimated_out, estimated_in, actual_out, actual_in, origin_iata,
	dest_iata, flight_status, last_polled_at, last_resolved_at,
	COALESCE(origin_gate,''), COALESCE(dest_gate,''),
	COALESCE(origin_terminal,''), COALESCE(dest_terminal,''),
	COALESCE(aircraft_type,''), COALESCE(dest_baggage_belt,''), resolved`

func scanFlightDetail(row pgx.Row, d *FlightDetail) error {
	if err := row.Scan(&d.PlanPartID, &d.Ident, &d.ICAO24, &d.Callsign, &d.ScheduledOut,
		&d.ScheduledIn, &d.EstimatedOut, &d.EstimatedIn, &d.ActualOut, &d.ActualIn,
		&d.OriginIATA, &d.DestIATA, &d.FlightStatus, &d.LastPolledAt, &d.LastResolvedAt,
		&d.OriginGate, &d.DestGate, &d.OriginTerminal, &d.DestTerminal,
		&d.AircraftType, &d.DestBaggageBelt, &d.Resolved); err != nil {
		return err
	}
	return nil
}

// HotelDetailFor loads the hotel satellite for a part, or (nil, nil) if none.
func (s *Store) HotelDetailFor(ctx context.Context, partID int64) (*HotelDetail, error) {
	var d HotelDetail
	err := scanHotelDetail(s.pool.QueryRow(ctx,
		`SELECT `+hotelDetailCols+` FROM hotel_details WHERE plan_part_id = $1`, partID), &d)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil //nolint:nilnil // genuine "no satellite"
	}
	if err != nil {
		return nil, err
	}
	return &d, nil
}

const hotelDetailCols = `plan_part_id, property_name, address, phone, room_type, kind, guests,
	standard_checkin, standard_checkout`

func scanHotelDetail(row pgx.Row, d *HotelDetail) error {
	var ci, co *time.Time
	if err := row.Scan(&d.PlanPartID, &d.PropertyName, &d.Address, &d.Phone, &d.RoomType, &d.Kind,
		&d.Guests, &ci, &co); err != nil {
		return err
	}
	d.StandardCheckin = formatTimeOfDay(ci)
	d.StandardCheckout = formatTimeOfDay(co)
	return nil
}

// formatTimeOfDay renders a pg TIME (decoded as a time.Time on the zero date)
// as "HH:MM", or nil when absent.
func formatTimeOfDay(t *time.Time) *string {
	if t == nil {
		return nil
	}
	s := t.Format("15:04")
	return &s
}

// TrainDetailFor loads the train satellite for a part, or (nil, nil) if none.
func (s *Store) TrainDetailFor(ctx context.Context, partID int64) (*TrainDetail, error) {
	var d TrainDetail
	err := scanTrainDetail(s.pool.QueryRow(ctx,
		`SELECT `+trainDetailCols+` FROM train_details WHERE plan_part_id = $1`, partID), &d)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil //nolint:nilnil // genuine "no satellite"
	}
	if err != nil {
		return nil, err
	}
	return &d, nil
}

const trainDetailCols = `plan_part_id, operator, service_no, coach, seat, class, platform`

func scanTrainDetail(row pgx.Row, d *TrainDetail) error {
	if err := row.Scan(&d.PlanPartID, &d.Operator, &d.ServiceNo, &d.Coach, &d.Seat, &d.Class, &d.Platform); err != nil {
		return err
	}
	return nil
}

// GroundDetailFor loads the ground satellite for a part, or (nil, nil) if none.
func (s *Store) GroundDetailFor(ctx context.Context, partID int64) (*GroundDetail, error) {
	var d GroundDetail
	err := scanGroundDetail(s.pool.QueryRow(ctx,
		`SELECT `+groundDetailCols+` FROM ground_details WHERE plan_part_id = $1`, partID), &d)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil //nolint:nilnil // genuine "no satellite"
	}
	if err != nil {
		return nil, err
	}
	return &d, nil
}

const groundDetailCols = `plan_part_id, provider, phone, vehicle, driver, pax`

func scanGroundDetail(row pgx.Row, d *GroundDetail) error {
	if err := row.Scan(&d.PlanPartID, &d.Provider, &d.Phone, &d.Vehicle, &d.Driver, &d.Pax); err != nil {
		return err
	}
	return nil
}

// DiningDetailFor loads the dining satellite for a part, or (nil, nil) if none.
func (s *Store) DiningDetailFor(ctx context.Context, partID int64) (*DiningDetail, error) {
	var d DiningDetail
	err := scanDiningDetail(s.pool.QueryRow(ctx,
		`SELECT `+diningDetailCols+` FROM dining_details WHERE plan_part_id = $1`, partID), &d)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil //nolint:nilnil // genuine "no satellite"
	}
	if err != nil {
		return nil, err
	}
	return &d, nil
}

const diningDetailCols = `plan_part_id, party_size, reservation_name, phone`

func scanDiningDetail(row pgx.Row, d *DiningDetail) error {
	if err := row.Scan(&d.PlanPartID, &d.PartySize, &d.ReservationName, &d.Phone); err != nil {
		return err
	}
	return nil
}

// ExcursionDetailFor loads the excursion satellite for a part, or (nil, nil).
func (s *Store) ExcursionDetailFor(ctx context.Context, partID int64) (*ExcursionDetail, error) {
	var d ExcursionDetail
	err := scanExcursionDetail(s.pool.QueryRow(ctx,
		`SELECT `+excursionDetailCols+` FROM excursion_details WHERE plan_part_id = $1`, partID), &d)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil //nolint:nilnil // genuine "no satellite"
	}
	if err != nil {
		return nil, err
	}
	return &d, nil
}

const excursionDetailCols = `plan_part_id, provider, ticket_count`

func scanExcursionDetail(row pgx.Row, d *ExcursionDetail) error {
	if err := row.Scan(&d.PlanPartID, &d.Provider, &d.TicketCount); err != nil {
		return err
	}
	return nil
}

// IceCreamDetailFor loads the ice-cream satellite for a part, or (nil, nil).
func (s *Store) IceCreamDetailFor(ctx context.Context, partID int64) (*IceCreamDetail, error) {
	var d IceCreamDetail
	err := scanIceCreamDetail(s.pool.QueryRow(ctx,
		`SELECT `+iceCreamDetailCols+` FROM ice_cream_details WHERE plan_part_id = $1`, partID), &d)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil //nolint:nilnil // genuine "no satellite"
	}
	if err != nil {
		return nil, err
	}
	return &d, nil
}

const iceCreamDetailCols = `plan_part_id, rating, what_ordered`

func scanIceCreamDetail(row pgx.Row, d *IceCreamDetail) error {
	if err := row.Scan(&d.PlanPartID, &d.Rating, &d.WhatOrdered); err != nil {
		return err
	}
	return nil
}

// IceCreamDetailUpdate carries the editable ice-cream fields; a nil pointer
// leaves that field unchanged (the COALESCE idiom shared with the other
// updaters).
type IceCreamDetailUpdate struct {
	Rating      *int
	WhatOrdered *string
}

// UpdateIceCreamDetail writes a rating and/or what-ordered edit, upserting the
// satellite row so an ice-cream part created before the detail existed still
// takes the edit.
func (s *Store) UpdateIceCreamDetail(ctx context.Context, partID int64, up IceCreamDetailUpdate) error {
	_, err := s.pool.Exec(ctx, `
		INSERT INTO ice_cream_details (plan_part_id, rating, what_ordered)
		VALUES ($1, COALESCE($2, 0), COALESCE($3, ''))
		ON CONFLICT (plan_part_id) DO UPDATE SET
			rating       = COALESCE($2, ice_cream_details.rating),
			what_ordered = COALESCE($3, ice_cream_details.what_ordered)`,
		partID, up.Rating, up.WhatOrdered)
	return err
}

// VehicleHireDetailFor loads the vehicle-hire satellite for a part, or
// (nil, nil).
func (s *Store) VehicleHireDetailFor(ctx context.Context, partID int64) (*VehicleHireDetail, error) {
	var d VehicleHireDetail
	err := scanVehicleHireDetail(s.pool.QueryRow(ctx,
		`SELECT `+vehicleHireDetailCols+` FROM vehicle_hire_details WHERE plan_part_id = $1`, partID), &d)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil //nolint:nilnil // genuine "no satellite"
	}
	if err != nil {
		return nil, err
	}
	return &d, nil
}

const vehicleHireDetailCols = `plan_part_id, category, vehicle, transmission, fuel_policy, mileage,
	excess_amount, excess_currency, deposit_amount, deposit_currency`

func scanVehicleHireDetail(row pgx.Row, d *VehicleHireDetail) error {
	if err := row.Scan(&d.PlanPartID, &d.Category, &d.Vehicle, &d.Transmission, &d.FuelPolicy, &d.Mileage,
		&d.ExcessAmount, &d.ExcessCurrency, &d.DepositAmount, &d.DepositCurrency); err != nil {
		return err
	}
	return nil
}

// VehicleHireDetailUpdate carries the editable subset of a vehicle-hire
// satellite; a nil pointer leaves that field unchanged (the COALESCE idiom
// shared with the other updaters).
type VehicleHireDetailUpdate struct {
	Category        *string
	Vehicle         *string
	Transmission    *string
	FuelPolicy      *string
	Mileage         *string
	ExcessAmount    *float64
	ExcessCurrency  *string
	DepositAmount   *float64
	DepositCurrency *string
}

// UpdateVehicleHireDetail writes a vehicle-hire detail edit, upserting the
// satellite row so a part predating its detail still takes the edit. The
// excess/deposit amounts can be set or corrected but not cleared back to
// NULL, mirroring how UpdateHotelDetail treats guests.
func (s *Store) UpdateVehicleHireDetail(ctx context.Context, partID int64, up VehicleHireDetailUpdate) error {
	_, err := s.pool.Exec(ctx, `
		INSERT INTO vehicle_hire_details (plan_part_id, category, vehicle, transmission,
			fuel_policy, mileage, excess_amount, excess_currency, deposit_amount, deposit_currency)
		VALUES ($1, COALESCE($2, ''), COALESCE($3, ''), COALESCE($4, ''), COALESCE($5, ''),
			COALESCE($6, ''), $7, COALESCE($8, ''), $9, COALESCE($10, ''))
		ON CONFLICT (plan_part_id) DO UPDATE SET
			category         = COALESCE($2, vehicle_hire_details.category),
			vehicle          = COALESCE($3, vehicle_hire_details.vehicle),
			transmission     = COALESCE($4, vehicle_hire_details.transmission),
			fuel_policy      = COALESCE($5, vehicle_hire_details.fuel_policy),
			mileage          = COALESCE($6, vehicle_hire_details.mileage),
			excess_amount    = COALESCE($7, vehicle_hire_details.excess_amount),
			excess_currency  = COALESCE($8, vehicle_hire_details.excess_currency),
			deposit_amount   = COALESCE($9, vehicle_hire_details.deposit_amount),
			deposit_currency = COALESCE($10, vehicle_hire_details.deposit_currency)`,
		partID, up.Category, up.Vehicle, up.Transmission, up.FuelPolicy, up.Mileage,
		up.ExcessAmount, up.ExcessCurrency, up.DepositAmount, up.DepositCurrency)
	return err
}

// ParkingDetailFor loads the parking satellite for a part, or (nil, nil).
func (s *Store) ParkingDetailFor(ctx context.Context, partID int64) (*ParkingDetail, error) {
	var d ParkingDetail
	err := scanParkingDetail(s.pool.QueryRow(ctx,
		`SELECT `+parkingDetailCols+` FROM parking_details WHERE plan_part_id = $1`, partID), &d)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil //nolint:nilnil // genuine "no satellite"
	}
	if err != nil {
		return nil, err
	}
	return &d, nil
}

const parkingDetailCols = `plan_part_id, car_park, operator, terminal, bay, entry_code, service, registration`

func scanParkingDetail(row pgx.Row, d *ParkingDetail) error {
	if err := row.Scan(&d.PlanPartID, &d.CarPark, &d.Operator, &d.Terminal, &d.Bay,
		&d.EntryCode, &d.Service, &d.Registration); err != nil {
		return err
	}
	return nil
}

// ParkingDetailUpdate carries the editable parking fields; a nil pointer
// leaves that field unchanged (the COALESCE idiom shared with the other
// updaters).
type ParkingDetailUpdate struct {
	CarPark      *string
	Operator     *string
	Terminal     *string
	Bay          *string
	EntryCode    *string
	Service      *string
	Registration *string
}

// UpdateParkingDetail writes a parking detail edit, upserting the satellite
// row so a part predating its detail still takes the edit.
func (s *Store) UpdateParkingDetail(ctx context.Context, partID int64, up ParkingDetailUpdate) error {
	_, err := s.pool.Exec(ctx, `
		INSERT INTO parking_details (plan_part_id, car_park, operator, terminal, bay,
			entry_code, service, registration)
		VALUES ($1, COALESCE($2, ''), COALESCE($3, ''), COALESCE($4, ''), COALESCE($5, ''),
			COALESCE($6, ''), COALESCE($7, ''), COALESCE($8, ''))
		ON CONFLICT (plan_part_id) DO UPDATE SET
			car_park     = COALESCE($2, parking_details.car_park),
			operator     = COALESCE($3, parking_details.operator),
			terminal     = COALESCE($4, parking_details.terminal),
			bay          = COALESCE($5, parking_details.bay),
			entry_code   = COALESCE($6, parking_details.entry_code),
			service      = COALESCE($7, parking_details.service),
			registration = COALESCE($8, parking_details.registration)`,
		partID, up.CarPark, up.Operator, up.Terminal, up.Bay, up.EntryCode,
		up.Service, up.Registration)
	return err
}

// The per-type detail updaters below all follow the IceCream pattern: a nil
// pointer leaves that field unchanged (COALESCE idiom), and each upserts the
// satellite row so a part predating its detail still takes the edit. Number
// fields (guests/pax/party_size/ticket_count) can be set or corrected but not
// cleared back to NULL, mirroring how cost_amount behaves on the plan.

// HotelDetailUpdate carries the editable subset of a hotel satellite.
type HotelDetailUpdate struct {
	PropertyName *string
	Phone        *string
	RoomType     *string
	Kind         *string
	Guests       *int
}

// UpdateHotelDetail writes a hotel detail edit, upserting the satellite row.
func (s *Store) UpdateHotelDetail(ctx context.Context, partID int64, up HotelDetailUpdate) error {
	_, err := s.pool.Exec(ctx, `
		INSERT INTO hotel_details (plan_part_id, property_name, phone, room_type, kind, guests)
		VALUES ($1, COALESCE($2, ''), COALESCE($3, ''), COALESCE($4, ''), COALESCE($5, ''), $6)
		ON CONFLICT (plan_part_id) DO UPDATE SET
			property_name = COALESCE($2, hotel_details.property_name),
			phone         = COALESCE($3, hotel_details.phone),
			room_type     = COALESCE($4, hotel_details.room_type),
			kind          = COALESCE($5, hotel_details.kind),
			guests        = COALESCE($6, hotel_details.guests)`,
		partID, up.PropertyName, up.Phone, up.RoomType, up.Kind, up.Guests)
	return err
}

// TrainDetailUpdate carries the editable subset of a train satellite.
type TrainDetailUpdate struct {
	Operator  *string
	ServiceNo *string
	Coach     *string
	Seat      *string
	Class     *string
	Platform  *string
}

// UpdateTrainDetail writes a train detail edit, upserting the satellite row.
func (s *Store) UpdateTrainDetail(ctx context.Context, partID int64, up TrainDetailUpdate) error {
	_, err := s.pool.Exec(ctx, `
		INSERT INTO train_details (plan_part_id, operator, service_no, coach, seat, class, platform)
		VALUES ($1, COALESCE($2, ''), COALESCE($3, ''), COALESCE($4, ''), COALESCE($5, ''), COALESCE($6, ''), COALESCE($7, ''))
		ON CONFLICT (plan_part_id) DO UPDATE SET
			operator   = COALESCE($2, train_details.operator),
			service_no = COALESCE($3, train_details.service_no),
			coach      = COALESCE($4, train_details.coach),
			seat       = COALESCE($5, train_details.seat),
			class      = COALESCE($6, train_details.class),
			platform   = COALESCE($7, train_details.platform)`,
		partID, up.Operator, up.ServiceNo, up.Coach, up.Seat, up.Class, up.Platform)
	return err
}

// GroundDetailUpdate carries the editable subset of a ground-transport satellite.
type GroundDetailUpdate struct {
	Provider *string
	Phone    *string
	Vehicle  *string
	Driver   *string
	Pax      *int
}

// UpdateGroundDetail writes a ground-transport detail edit, upserting the row.
func (s *Store) UpdateGroundDetail(ctx context.Context, partID int64, up GroundDetailUpdate) error {
	_, err := s.pool.Exec(ctx, `
		INSERT INTO ground_details (plan_part_id, provider, phone, vehicle, driver, pax)
		VALUES ($1, COALESCE($2, ''), COALESCE($3, ''), COALESCE($4, ''), COALESCE($5, ''), $6)
		ON CONFLICT (plan_part_id) DO UPDATE SET
			provider = COALESCE($2, ground_details.provider),
			phone    = COALESCE($3, ground_details.phone),
			vehicle  = COALESCE($4, ground_details.vehicle),
			driver   = COALESCE($5, ground_details.driver),
			pax      = COALESCE($6, ground_details.pax)`,
		partID, up.Provider, up.Phone, up.Vehicle, up.Driver, up.Pax)
	return err
}

// DiningDetailUpdate carries the editable subset of a dining satellite.
type DiningDetailUpdate struct {
	PartySize       *int
	ReservationName *string
	Phone           *string
}

// UpdateDiningDetail writes a dining detail edit, upserting the satellite row.
func (s *Store) UpdateDiningDetail(ctx context.Context, partID int64, up DiningDetailUpdate) error {
	_, err := s.pool.Exec(ctx, `
		INSERT INTO dining_details (plan_part_id, party_size, reservation_name, phone)
		VALUES ($1, $2, COALESCE($3, ''), COALESCE($4, ''))
		ON CONFLICT (plan_part_id) DO UPDATE SET
			party_size       = COALESCE($2, dining_details.party_size),
			reservation_name = COALESCE($3, dining_details.reservation_name),
			phone            = COALESCE($4, dining_details.phone)`,
		partID, up.PartySize, up.ReservationName, up.Phone)
	return err
}

// ExcursionDetailUpdate carries the editable subset of an excursion satellite.
type ExcursionDetailUpdate struct {
	Provider    *string
	TicketCount *int
}

// UpdateExcursionDetail writes an excursion detail edit, upserting the row.
func (s *Store) UpdateExcursionDetail(ctx context.Context, partID int64, up ExcursionDetailUpdate) error {
	_, err := s.pool.Exec(ctx, `
		INSERT INTO excursion_details (plan_part_id, provider, ticket_count)
		VALUES ($1, COALESCE($2, ''), $3)
		ON CONFLICT (plan_part_id) DO UPDATE SET
			provider     = COALESCE($2, excursion_details.provider),
			ticket_count = COALESCE($3, excursion_details.ticket_count)`,
		partID, up.Provider, up.TicketCount)
	return err
}

// MeetingDetailFor loads the meeting satellite for a part, or (nil, nil).
func (s *Store) MeetingDetailFor(ctx context.Context, partID int64) (*MeetingDetail, error) {
	var d MeetingDetail
	err := scanMeetingDetail(s.pool.QueryRow(ctx,
		`SELECT `+meetingDetailCols+` FROM meeting_details WHERE plan_part_id = $1`, partID), &d)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil //nolint:nilnil // genuine "no satellite"
	}
	if err != nil {
		return nil, err
	}
	return &d, nil
}

const meetingDetailCols = `plan_part_id, location, organiser, platform`

func scanMeetingDetail(row pgx.Row, d *MeetingDetail) error {
	if err := row.Scan(&d.PlanPartID, &d.Location, &d.Organiser, &d.Platform); err != nil {
		return err
	}
	return nil
}

// EventDetailFor loads the event satellite for a part, or (nil, nil).
func (s *Store) EventDetailFor(ctx context.Context, partID int64) (*EventDetail, error) {
	var d EventDetail
	err := scanEventDetail(s.pool.QueryRow(ctx,
		`SELECT `+eventDetailCols+` FROM event_details WHERE plan_part_id = $1`, partID), &d)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil //nolint:nilnil // genuine "no satellite"
	}
	if err != nil {
		return nil, err
	}
	return &d, nil
}

const eventDetailCols = `plan_part_id, performer, category, venue_area, url`

func scanEventDetail(row pgx.Row, d *EventDetail) error {
	if err := row.Scan(&d.PlanPartID, &d.Performer, &d.Category, &d.VenueArea, &d.URL); err != nil {
		return err
	}
	return nil
}

// ----- Passengers (the trigger keeps trip_members in sync) -----

// AddPlanPassenger adds a passenger to a plan. The DB trigger ensures the
// matching trip_members viewer row.
func (s *Store) AddPlanPassenger(ctx context.Context, planID, userID int64) error {
	// An explicit per-plan add is "manual" (via_trip = false): it always sees
	// the plan and is never auto-removed when the plan is hidden, even if the
	// row was originally materialised from a trip-level passenger (#20).
	_, err := s.pool.Exec(ctx,
		`INSERT INTO plan_passengers (plan_id, user_id, via_trip) VALUES ($1, $2, false)
		 ON CONFLICT (plan_id, user_id) DO UPDATE SET via_trip = false`, planID, userID)
	return err
}

// RemovePlanPassenger drops an explicit per-plan passenger assignment. If the
// user is still a trip-level passenger (#20) and the plan is visible to them,
// the row is kept and re-derived as trip-level (via_trip = true) rather than
// deleted — you can't evict a trip passenger from a non-hidden plan one plan at
// a time; remove the trip passenger (or hide the plan) for that. Otherwise the
// row is deleted. The trip membership is left intact either way (once on the
// trip, they stay a viewer). Returns ErrNotFound when no passenger row exists.
func (s *Store) RemovePlanPassenger(ctx context.Context, planID, userID int64) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	if _, err := tx.Exec(ctx,
		`SELECT 1 FROM trips t JOIN plans p ON p.trip_id = t.id WHERE p.id = $1 FOR UPDATE OF t`,
		planID); err != nil {
		return err
	}
	// Still a trip passenger on a plan they may see → keep the row as
	// trip-derived (drops only the manual override).
	tag, err := tx.Exec(ctx, `
		UPDATE plan_passengers SET via_trip = true
		 WHERE plan_id = $1 AND user_id = $2
		   AND plan_visible_to_member($1, $2)
		   AND EXISTS (
		     SELECT 1 FROM trip_passengers tp
		     JOIN plans pl ON pl.id = $1
		     WHERE tp.trip_id = pl.trip_id AND tp.user_id = $2)`, planID, userID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() > 0 {
		return tx.Commit(ctx)
	}
	// Otherwise drop the assignment outright.
	del, err := tx.Exec(ctx,
		`DELETE FROM plan_passengers WHERE plan_id = $1 AND user_id = $2`, planID, userID)
	if err != nil {
		return err
	}
	if del.RowsAffected() == 0 {
		return ErrNotFound
	}
	return tx.Commit(ctx)
}

// PassengersByPlan returns a plan_id → []user_id map for the given plans. Plans
// with no passengers are absent from the map.
func (s *Store) PassengersByPlan(ctx context.Context, planIDs []int64) (map[int64][]int64, error) {
	out := map[int64][]int64{}
	if len(planIDs) == 0 {
		return out, nil
	}
	rows, err := s.pool.Query(ctx,
		`SELECT plan_id, user_id FROM plan_passengers WHERE plan_id = ANY($1) ORDER BY plan_id, user_id`,
		planIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var pid, uid int64
		if err := rows.Scan(&pid, &uid); err != nil {
			return nil, err
		}
		out[pid] = append(out[pid], uid)
	}
	return out, rows.Err()
}

// IsTripPassenger reports whether userID is a passenger on any plan in tripID
// (i.e. they're travelling on the trip, not merely a shared viewer). The trip
// list uses it to file passenger trips under "My trips" and badge them
// (issue #19).
func (s *Store) IsTripPassenger(ctx context.Context, tripID, userID int64) (bool, error) {
	var ok bool
	// A passenger on any of the trip's plans, OR a trip-level passenger (#20).
	// The latter covers a passenger on a trip whose plans are all hidden from
	// them, or an empty trip, so it still files under their "My trips".
	err := s.pool.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM plan_passengers pp
			JOIN plans pl ON pl.id = pp.plan_id
			WHERE pl.trip_id = $1 AND pp.user_id = $2)
		    OR EXISTS (
			SELECT 1 FROM trip_passengers tp
			WHERE tp.trip_id = $1 AND tp.user_id = $2)`, tripID, userID).Scan(&ok)
	return ok, err
}

// PlanOwners returns the creator (owner) user id for each plan id, in one
// query. Used to label tracker parts with who added them.
func (s *Store) PlanOwners(ctx context.Context, planIDs []int64) (map[int64]int64, error) {
	out := map[int64]int64{}
	if len(planIDs) == 0 {
		return out, nil
	}
	rows, err := s.pool.Query(ctx,
		`SELECT id, created_by FROM plans WHERE id = ANY($1)`, planIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var planID int64
		var ownerID *int64
		if err := rows.Scan(&planID, &ownerID); err != nil {
			return nil, err
		}
		if ownerID != nil {
			out[planID] = *ownerID
		}
	}
	return out, rows.Err()
}

// SuppliersByPlan returns each plan's supplier_name (the airline/operator a
// booking is with) keyed by plan id, in one query, so the map row can show it
// without loading whole plans. Plans with an empty supplier_name are omitted.
func (s *Store) SuppliersByPlan(ctx context.Context, planIDs []int64) (map[int64]string, error) {
	out := map[int64]string{}
	if len(planIDs) == 0 {
		return out, nil
	}
	rows, err := s.pool.Query(ctx,
		`SELECT id, supplier_name FROM plans WHERE id = ANY($1)`, planIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var planID int64
		var name string
		if err := rows.Scan(&planID, &name); err != nil {
			return nil, err
		}
		if name != "" {
			out[planID] = name
		}
	}
	return out, rows.Err()
}

// TitlesByPlan returns the title of each plan, keyed by plan id, in one query.
// Used to copy a plan's user-facing name onto its tracker parts so the map
// marker can show it. Plans with an empty title are omitted.
func (s *Store) TitlesByPlan(ctx context.Context, planIDs []int64) (map[int64]string, error) {
	out := map[int64]string{}
	if len(planIDs) == 0 {
		return out, nil
	}
	rows, err := s.pool.Query(ctx,
		`SELECT id, title FROM plans WHERE id = ANY($1)`, planIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var planID int64
		var title string
		if err := rows.Scan(&planID, &title); err != nil {
			return nil, err
		}
		if title != "" {
			out[planID] = title
		}
	}
	return out, rows.Err()
}

// TripOwnersByPlan returns the owner (creator) user id of each plan's containing
// trip, keyed by plan id, in one query. The map hashes it to a per-person
// colour so each person's trips share a hue (issue #13). Plans whose trip has a
// NULL created_by are omitted.
func (s *Store) TripOwnersByPlan(ctx context.Context, planIDs []int64) (map[int64]int64, error) {
	out := map[int64]int64{}
	if len(planIDs) == 0 {
		return out, nil
	}
	rows, err := s.pool.Query(ctx,
		`SELECT p.id, t.created_by
		   FROM plans p
		   JOIN trips t ON t.id = p.trip_id
		  WHERE p.id = ANY($1)`, planIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var planID int64
		var ownerID *int64
		if err := rows.Scan(&planID, &ownerID); err != nil {
			return nil, err
		}
		if ownerID != nil {
			out[planID] = *ownerID
		}
	}
	return out, rows.Err()
}

// ----- Per-plan visibility -----

// PlanVisibility is the per-plan privacy override. A nil result (ErrNotFound)
// means the default "everyone on the trip".
type PlanVisibility struct {
	PlanID  int64
	Mode    string // hidden_from|only_visible_to
	UserIDs []int64
}

// PlanVisibilityFor returns the per-plan visibility row, or ErrNotFound when
// the plan uses the default everyone-on-trip rule.
func (s *Store) PlanVisibilityFor(ctx context.Context, planID int64) (*PlanVisibility, error) {
	v := PlanVisibility{PlanID: planID}
	err := s.pool.QueryRow(ctx,
		`SELECT mode FROM plan_visibility WHERE plan_id = $1`, planID).Scan(&v.Mode)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	rows, err := s.pool.Query(ctx,
		`SELECT user_id FROM plan_visibility_members WHERE plan_id = $1 ORDER BY user_id`, planID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var uid int64
		if err := rows.Scan(&uid); err != nil {
			return nil, err
		}
		v.UserIDs = append(v.UserIDs, uid)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return &v, nil
}

// SetPlanVisibility writes the parent mode row and member list atomically. An
// empty mode clears the override (back to everyone-on-trip); the
// plan_visibility_members rows cascade away with the parent. The structure
// (one mode per plan_id parent row) makes a mixed-mode plan unrepresentable, so
// no app-side mode enforcement is needed.
func (s *Store) SetPlanVisibility(ctx context.Context, planID int64, mode string, userIDs []int64) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	// Lock the trip so the visibility change + trip-passenger reconcile below is
	// serialized against concurrent plan creation / passenger adds (issue #20).
	if _, err := tx.Exec(ctx,
		`SELECT 1 FROM trips t JOIN plans p ON p.trip_id = t.id WHERE p.id = $1 FOR UPDATE OF t`,
		planID); err != nil {
		return err
	}

	// Clearing or replacing always starts by dropping the existing parent row
	// (members cascade), so the write is idempotent and never leaves a stale
	// mode or member.
	if _, err := tx.Exec(ctx, `DELETE FROM plan_visibility WHERE plan_id = $1`, planID); err != nil {
		return err
	}
	if mode != "" {
		if _, err := tx.Exec(ctx,
			`INSERT INTO plan_visibility (plan_id, mode) VALUES ($1, $2)`, planID, mode); err != nil {
			return err
		}
		for _, uid := range userIDs {
			if _, err := tx.Exec(ctx,
				`INSERT INTO plan_visibility_members (plan_id, user_id) VALUES ($1, $2)
				 ON CONFLICT DO NOTHING`, planID, uid); err != nil {
				return err
			}
		}
	}

	// Reconcile trip-level passengers (issue #20) against the new visibility:
	// materialise the trip's passengers onto this plan if they may now see it,
	// and drop the via_trip rows of any passenger it's now hidden from. Manual
	// (via_trip = false) rows are never touched.
	if _, err := tx.Exec(ctx,
		`INSERT INTO plan_passengers (plan_id, user_id, via_trip)
		 SELECT $1, tp.user_id, true
		   FROM trip_passengers tp
		   JOIN plans p ON p.id = $1 AND p.trip_id = tp.trip_id
		  WHERE plan_visible_to_member($1, tp.user_id)
		 ON CONFLICT (plan_id, user_id) DO NOTHING`, planID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx,
		`DELETE FROM plan_passengers
		  WHERE plan_id = $1 AND via_trip = true
		    AND NOT plan_visible_to_member($1, user_id)`, planID); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// ----- Visibility predicate (implemented now — spec §4) -----

// planVisibleExpr is the single source of truth for the two-tier, friend-gated
// plan-visibility rule (spec §4). It returns a SQL boolean for a query that
// already has the plan row aliased as `plan` and its trip row as `trip` in
// scope, with `viewer` the SQL token (a placeholder like `$2`, or a column like
// `u.id`) identifying the viewing user.
//
// The trip owner always sees their plans. Every other viewer V must be an
// ACCEPTED friend of the owner for any grant to be live (pending shares stay
// dormant until accepted; unfriending revokes). Beyond the friend gate there
// are two grant tiers: a plan-scoped grant (V is the plan creator, a passenger,
// the plan is share_all_friends, or V is named in an only_visible_to set) lets
// V see ONLY that plan; a trip-level grant (V is a trip_member, or the trip is
// share_all_friends_role) lets V see every non-restricted plan (not the ones an
// only_visible_to excludes them from, nor a hidden_from naming them).
//
// Routing every call site (CanViewPlan, ListVisiblePlanParts, VisiblePlanUserIDs,
// and the tracker/calendar feeds) through this one builder is deliberate: the
// rule previously lived as five hand-copied SQL fragments that drifted apart,
// leaving the tracker and calendar feeds gating on a stale trip-member-only rule.
func planVisibleExpr(plan, trip, viewer string) string {
	return strings.NewReplacer("{P}", plan, "{T}", trip, "{V}", viewer).Replace(`(
	       {T}.created_by = {V}
	    OR (
	         EXISTS (SELECT 1 FROM friendships f
	                 WHERE f.status = 'accepted'
	                   AND f.user_low = LEAST({T}.created_by, {V})
	                   AND f.user_high = GREATEST({T}.created_by, {V}))
	         AND (
	              {P}.created_by = {V}
	           OR EXISTS (SELECT 1 FROM plan_passengers pp
	                      WHERE pp.plan_id = {P}.id AND pp.user_id = {V})
	           OR {P}.share_all_friends
	           OR EXISTS (SELECT 1 FROM plan_visibility pv
	                      JOIN plan_visibility_members m ON m.plan_id = pv.plan_id
	                      WHERE pv.plan_id = {P}.id
	                        AND pv.mode = 'only_visible_to'
	                        AND m.user_id = {V})
	           OR (
	                ( EXISTS (SELECT 1 FROM trip_members tm
	                          WHERE tm.trip_id = {P}.trip_id AND tm.user_id = {V})
	                  OR {T}.share_all_friends_role IS NOT NULL )
	                AND (
	                     NOT EXISTS (SELECT 1 FROM plan_visibility pv WHERE pv.plan_id = {P}.id)
	                  OR EXISTS (SELECT 1 FROM plan_visibility pv
	                             WHERE pv.plan_id = {P}.id AND pv.mode = 'hidden_from'
	                               AND NOT EXISTS (SELECT 1 FROM plan_visibility_members m
	                                               WHERE m.plan_id = {P}.id AND m.user_id = {V}))
	                    )
	              )
	         )
	       )
	)`)
}

// bookingDetailsVisibleExpr builds the SQL boolean deciding whether viewer
// may see a plan's booking details (confirmation_ref, ticket_number and the
// cost), on top of seeing the plan at all (issue #163). Those stay with the
// people the booking is for or who manage it: the trip owner, the plan's
// creator, its passengers (the trip's passengers too, since a plan moved in
// from another trip carries no via_trip rows for them), owner/editor trip
// members and superusers, so an admin editing a plan never saves blanked
// fields over the real ones. Everyone the plan is merely shared with, a
// viewer member, a share-all friend or an only_visible_to friend, sees the
// plan without them. Parameters are as for planVisibleExpr.
func bookingDetailsVisibleExpr(plan, trip, viewer string) string {
	return strings.NewReplacer("{P}", plan, "{T}", trip, "{V}", viewer).Replace(`(
	       {T}.created_by = {V}
	    OR {P}.created_by = {V}
	    OR EXISTS (SELECT 1 FROM plan_passengers pp
	               WHERE pp.plan_id = {P}.id AND pp.user_id = {V})
	    OR EXISTS (SELECT 1 FROM trip_passengers tp
	               WHERE tp.trip_id = {P}.trip_id AND tp.user_id = {V})
	    OR EXISTS (SELECT 1 FROM trip_members tm
	               WHERE tm.trip_id = {P}.trip_id AND tm.user_id = {V}
	                 AND tm.role IN ('owner','editor'))
	    OR EXISTS (SELECT 1 FROM users u WHERE u.id = {V} AND u.is_superuser)
	)`)
}

// CanSeeBookingDetails reports whether viewerID may see planID's booking
// details (see bookingDetailsVisibleExpr). A missing plan returns false.
func (s *Store) CanSeeBookingDetails(ctx context.Context, planID, viewerID int64) (bool, error) {
	var ok bool
	err := s.pool.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM plans p
			JOIN trips t ON t.id = p.trip_id
			WHERE p.id = $1
			  AND `+bookingDetailsVisibleExpr("p", "t", "$2")+`
		)`, planID, viewerID).Scan(&ok)
	return ok, err
}

// canViewPlanPredicate is planVisibleExpr wrapped as an EXISTS keyed on
// $1 = planID, $2 = viewerID, so a missing plan returns false.
var canViewPlanPredicate = `
	EXISTS (
		SELECT 1 FROM plans p
		JOIN trips t ON t.id = p.trip_id
		WHERE p.id = $1
		  AND ` + planVisibleExpr("p", "t", "$2") + `
	)`

// CanViewPlan reports whether viewerID may see planID under the spec §4
// predicate. showAllForSuperuser keeps the existing superuser bypass: when
// true (caller must verify the session is a superuser opting in), it is a mere
// existence check so a missing plan still returns false.
func (s *Store) CanViewPlan(ctx context.Context, planID, viewerID int64, showAllForSuperuser bool) (bool, error) {
	if showAllForSuperuser {
		var n int
		err := s.pool.QueryRow(ctx,
			`SELECT 1 FROM plans WHERE id = $1`, planID).Scan(&n)
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return false, nil
			}
			return false, err
		}
		return true, nil
	}
	var ok bool
	err := s.pool.QueryRow(ctx, `SELECT `+canViewPlanPredicate, planID, viewerID).Scan(&ok)
	return ok, err
}

// ListVisiblePlanPartsOpts narrows ListVisiblePlanParts. A nil time bound is
// open-ended; TripID==0 means "any trip the viewer can see".
type ListVisiblePlanPartsOpts struct {
	TripID              int64
	ShowAllForSuperuser bool
	IncludeDismissed    bool
	// Type, when non-empty, restricts to plans of that type (e.g. "flight"
	// for the tracker).
	Type string
}

// ListVisiblePlanParts returns the parts the viewer is allowed to see (their
// plan passes the §4 predicate), newest-startable last. Bodies for the join to
// satellite details are filled in by the feature waves; the visibility gate is
// authoritative here.
func (s *Store) ListVisiblePlanParts(ctx context.Context, viewerID int64, opts ListVisiblePlanPartsOpts) ([]*PlanPart, error) {
	conds := []string{}
	args := []any{viewerID}
	// viewerID is $1; correlate to the outer pl/t rows via the shared builder.
	visible := planVisibleExpr("pl", "t", "$1")
	if !opts.ShowAllForSuperuser {
		conds = append(conds, visible)
	}
	if opts.TripID != 0 {
		args = append(args, opts.TripID)
		conds = append(conds, `pl.trip_id = $`+strconv.Itoa(len(args)))
	}
	if opts.Type != "" {
		args = append(args, opts.Type)
		conds = append(conds, `pl.type = $`+strconv.Itoa(len(args)))
	}
	if !opts.IncludeDismissed {
		conds = append(conds, `part.dismissed_at IS NULL`)
	}
	q := `SELECT part.id, part.plan_id, pl.type, part.seq, part.starts_at,
		part.ends_at, part.start_tz, part.end_tz,
		part.start_label, part.start_lat, part.start_lon,
		part.end_label, part.end_lat, part.end_lon,
		part.status, part.supersedes_id, part.dismissed_at,
		part.created_at, part.updated_at,
		part.start_address, part.end_address,
		part.start_tz_source, part.end_tz_source
		FROM plan_parts part
		JOIN plans pl ON pl.id = part.plan_id
		JOIN trips t ON t.id = pl.trip_id`
	if len(conds) > 0 {
		q += " WHERE " + strings.Join(conds, " AND ")
	}
	q += " ORDER BY part.starts_at ASC"
	rows, err := s.pool.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*PlanPart
	for rows.Next() {
		var p PlanPart
		if err := rows.Scan(&p.ID, &p.PlanID, &p.Type, &p.Seq, &p.StartsAt,
			&p.EndsAt, &p.StartTZ, &p.EndTZ,
			&p.StartLabel, &p.StartLat, &p.StartLon,
			&p.EndLabel, &p.EndLat, &p.EndLon,
			&p.Status, &p.SupersedesID, &p.DismissedAt,
			&p.CreatedAt, &p.UpdatedAt,
			&p.StartAddress, &p.EndAddress,
			&p.StartTZSource, &p.EndTZSource); err != nil {
			return nil, err
		}
		out = append(out, &p)
	}
	return out, rows.Err()
}

// VisiblePlanUserIDs returns the user IDs that can see the plan through any
// non-superuser path — used by publishers to populate the VisibleTo set on
// SSE events. It is the set form of the §4 predicate: trip owner + every trip
// member who passes the per-plan rule, unioned with passengers and the plan
// creator (who are always granted).
//
// Named VisiblePlanUserIDs (the flight-keyed VisibleUserIDs it once shared the
// concept with was retired with the legacy flight surface in Wave 3). Callers
// fanning out plan-part SSE events should call this.
func (s *Store) VisiblePlanUserIDs(ctx context.Context, planID int64) ([]int64, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT u.id FROM users u
		JOIN plans p ON p.id = $1
		JOIN trips t ON t.id = p.trip_id
		WHERE `+planVisibleExpr("p", "t", "u.id"), planID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []int64
	for rows.Next() {
		var uid int64
		if err := rows.Scan(&uid); err != nil {
			return nil, err
		}
		out = append(out, uid)
	}
	return out, rows.Err()
}
