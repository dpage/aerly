package store

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// Tracker re-scope (spec §7) + poller re-key (plan §5 1C).
//
// The poller and the providers (Tracker / Resolver / DeadReckoner / SpeedGate)
// all consume a *Flight value and key positions on its ID. Wave 1C re-keys that
// machinery from flights.id to plan_parts.id with ZERO behavioural change: we
// keep the exact same *Flight carrier struct the providers already use, but
// populate it from the flight_details + plan_parts + plans join (so Flight.ID
// now carries the plan_part_id) and target the write helpers at flight_details
// / plan_parts. Positions key on plan_part_id. The dead-reckoning, the resolver
// throttle, and the status derivation are unchanged — only the source/target
// tables moved.
//
// Coordinate columns live on plan_parts (start_lat/lon, end_lat/lon); schedule,
// airframe, the rich status enum, and the poll/resolve timestamps live on
// flight_details. notes/created_by come from the owning plan.

// flightPartColumns projects a flight-type plan_part + its flight_details + the
// owning plan into the legacy Flight shape. part.id becomes Flight.ID, so every
// downstream call (Track, LatestRealPosition, InsertPosition, …) keys on the
// plan_part_id without the providers knowing the difference.
const flightPartColumns = `part.id, fd.ident, fd.scheduled_out, fd.scheduled_in,
	fd.estimated_out, fd.estimated_in, fd.actual_out, fd.actual_in,
	fd.origin_iata, part.start_lat, part.start_lon,
	fd.dest_iata, part.end_lat, part.end_lon,
	fd.flight_status, fd.icao24, fd.callsign, fd.last_polled_at, fd.last_resolved_at,
	pl.created_by, pl.notes,
	COALESCE(fd.origin_gate, ''), COALESCE(fd.dest_gate, ''),
	COALESCE(fd.origin_terminal, ''), COALESCE(fd.dest_terminal, ''),
	COALESCE(fd.dest_baggage_belt, ''),
	fd.resolved,
	FALSE,
	part.start_tz_source,
	part.created_at, part.updated_at`

const flightPartFrom = `FROM plan_parts part
	JOIN flight_details fd ON fd.plan_part_id = part.id
	JOIN plans pl ON pl.id = part.plan_id`

// scanFlightPart reads the flightPartColumns projection into a *Flight. The
// *Flight carrier struct is the one the providers/poller consume; IsPublic is
// always false (the concept moved to plan_visibility), and CreatedBy/Notes come
// from the owning plan.
func scanFlightPart(row pgx.Row) (*Flight, error) {
	var f Flight
	if err := row.Scan(
		&f.ID, &f.Ident, &f.ScheduledOut, &f.ScheduledIn,
		&f.EstimatedOut, &f.EstimatedIn, &f.ActualOut, &f.ActualIn,
		&f.OriginIATA, &f.OriginLat, &f.OriginLon,
		&f.DestIATA, &f.DestLat, &f.DestLon,
		&f.Status, &f.ICAO24, &f.Callsign, &f.LastPolledAt, &f.LastResolvedAt,
		&f.CreatedBy, &f.Notes,
		&f.OriginGate, &f.DestGate, &f.OriginTerminal, &f.DestTerminal,
		&f.DestBaggageBelt,
		&f.Resolved,
		&f.IsPublic,
		&f.StartTZSource,
		&f.CreatedAt, &f.UpdatedAt,
	); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	return &f, nil
}

// ActiveFlightParts is the part-keyed replacement for ActiveFlights: flight
// plan_parts worth polling — non-terminal flight_status whose departure is past
// (or within 30 minutes of being so). The status filter and the departure
// bound are identical to ActiveFlights; only the table moved from flights to
// flight_details + plan_parts. Dismissed (tidied-away) parts are excluded.
func (s *Store) ActiveFlightParts(ctx context.Context, now time.Time) ([]*Flight, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT `+flightPartColumns+` `+flightPartFrom+`
		WHERE fd.flight_status NOT IN ('Arrived', 'Cancelled', 'Diverted')
		  AND part.dismissed_at IS NULL
		  AND $1 >= fd.scheduled_out - INTERVAL '30 minutes'
		ORDER BY fd.scheduled_out ASC`, now)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*Flight
	for rows.Next() {
		f, err := scanFlightPart(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

// FlightPartsNeedingMetadata returns non-terminal flight parts in the band
// between 12h and 30min before departure — i.e. close enough that the airline
// has likely published gate/airframe (and any real schedule), but not yet
// inside the ActiveFlightParts position-tracking window. The poller resolves
// these for metadata only (gate/airframe/schedule), without polling positions,
// so a gate published hours ahead surfaces promptly instead of waiting until
// 30 minutes before departure. The 12h bound matches lateRefreshWindow; the
// 30min bound matches ActiveFlightParts, so the two passes partition cleanly.
//
// A Cancelled part is also returned, from 12h out until its departure (the
// later of the timetabled and revised times), so that a cancellation the
// provider withdraws is noticed and the flight reinstated. It stays out of
// ActiveFlightParts, having no position worth tracking, so this pass covers its
// last 30 minutes too.
func (s *Store) FlightPartsNeedingMetadata(ctx context.Context, now time.Time) ([]*Flight, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT `+flightPartColumns+` `+flightPartFrom+`
		WHERE part.dismissed_at IS NULL
		  AND $1 >= fd.scheduled_out - INTERVAL '12 hours'
		  AND ((fd.flight_status NOT IN ('Arrived', 'Cancelled', 'Diverted')
		        AND $1 < fd.scheduled_out - INTERVAL '30 minutes')
		    OR (fd.flight_status = 'Cancelled'
		        AND $1 < GREATEST(fd.scheduled_out, fd.estimated_out)))
		ORDER BY fd.scheduled_out ASC`, now)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*Flight
	for rows.Next() {
		f, err := scanFlightPart(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

// postArrivalWindow is how long a part stays worth resolving after it has
// landed. It exists because the two useful arrival facts land at different
// times: the aircraft is down (so the part is rightly Arrived and no longer
// worth tracking a position for) some minutes before the airport publishes the
// baggage belt the traveller actually needs. Keep it in step with the poller's
// postArrivalPollInterval, which decides how often inside this window we ask.
const postArrivalWindow = "45 minutes"

// FlightPartsRecentlyArrived returns parts that have landed within
// postArrivalWindow: Arrived (not Cancelled or Diverted, whose stories are
// over) and past the arrival we believe, but not long past it. The poller
// resolves these for metadata only, with no position tracking, so a belt
// published at or just after touchdown still reaches the traveller instead of
// being missed by a poll set the part has already dropped out of.
//
// The window is measured against the same actual-then-estimate-then-schedule
// arrival the status derivation uses, so a flight that ran late gets its 45
// minutes from when it really landed. Bounding it matters: without the upper
// bound this would return every historical flight ever flown and re-resolve
// the lot on each tick.
func (s *Store) FlightPartsRecentlyArrived(ctx context.Context, now time.Time) ([]*Flight, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT `+flightPartColumns+` `+flightPartFrom+`
		WHERE fd.flight_status = 'Arrived'
		  AND part.dismissed_at IS NULL
		  AND $1 >  COALESCE(fd.actual_in, fd.estimated_in, fd.scheduled_in)
		  AND $1 <= COALESCE(fd.actual_in, fd.estimated_in, fd.scheduled_in)
		           + INTERVAL '`+postArrivalWindow+`'
		ORDER BY fd.scheduled_out ASC`, now)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*Flight
	for rows.Next() {
		f, err := scanFlightPart(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

// FlightPartByID returns the flight carrier for a single plan_part_id, or
// ErrNotFound if the part has no flight_details (not a flight part) or doesn't
// exist. Part-keyed counterpart of FlightByID.
func (s *Store) FlightPartByID(ctx context.Context, partID int64) (*Flight, error) {
	return scanFlightPart(s.pool.QueryRow(ctx,
		`SELECT `+flightPartColumns+` `+flightPartFrom+` WHERE part.id = $1`, partID))
}

// FlightPartsWithMissingCoords returns every flight part with at least one NULL
// coord column on its plan_part. Part-keyed counterpart of
// FlightsWithMissingCoords used by the periodic sweep. Terminal-status parts are
// NOT excluded — historical routes still want coords for the map view.
func (s *Store) FlightPartsWithMissingCoords(ctx context.Context) ([]*Flight, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT `+flightPartColumns+` `+flightPartFrom+`
		WHERE part.start_lat IS NULL OR part.start_lon IS NULL
		   OR part.end_lat   IS NULL OR part.end_lon   IS NULL
		ORDER BY fd.scheduled_out ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*Flight
	for rows.Next() {
		f, err := scanFlightPart(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

// ProvisionalFlightParts returns every live (non-dismissed), non-terminal flight
// part the provider hasn't confirmed yet (resolved = false), oldest departure
// first. These are the candidates for the sweep's provisional re-resolution
// pass — including on-table flights whose coords are already filled, which
// FlightPartsWithMissingCoords never returns. Terminal-status rows are excluded
// so we don't spend resolver quota re-resolving arrived/cancelled history.
func (s *Store) ProvisionalFlightParts(ctx context.Context) ([]*Flight, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT `+flightPartColumns+` `+flightPartFrom+`
		WHERE fd.resolved = false
		  AND fd.flight_status NOT IN ('Arrived', 'Cancelled', 'Diverted')
		  AND part.dismissed_at IS NULL
		ORDER BY fd.scheduled_out ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*Flight
	for rows.Next() {
		f, err := scanFlightPart(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

// FlightPartsByPlanMissingCoords returns the flight parts of a single plan that
// have at least one NULL coord column. It scopes FlightPartsWithMissingCoords to
// one plan so the one-shot backfill fired right after ingest only touches the
// flight(s) just committed, rather than re-scanning every stuck row.
func (s *Store) FlightPartsByPlanMissingCoords(ctx context.Context, planID int64) ([]*Flight, error) {
	rows, err := s.pool.Query(ctx, `
		SELECT `+flightPartColumns+` `+flightPartFrom+`
		WHERE part.plan_id = $1
		  AND (part.start_lat IS NULL OR part.start_lon IS NULL
		    OR part.end_lat   IS NULL OR part.end_lon   IS NULL)
		ORDER BY fd.scheduled_out ASC`, planID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*Flight
	for rows.Next() {
		f, err := scanFlightPart(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, f)
	}
	return out, rows.Err()
}

// BackfillPayload carries optional resolver-supplied metadata for a flight
// part that was created with blanks. The poller uses this to fill in airports,
// airframe, and notes the first time it sees the part in its active window.
// Empty / zero values are ignored — BackfillFlightPart only touches columns
// whose current value is empty so user-typed entries are never overwritten.
type BackfillPayload struct {
	OriginIATA string
	OriginLat  float64
	OriginLon  float64
	DestIATA   string
	DestLat    float64
	DestLon    float64
	ICAO24     string
	Callsign   string
	Notes      string
	// Terminal is backfilled only-fill-empty here on the coord/backfill path
	// (flightcoord.Fill). The poller's resolveAndUpdate instead writes it via
	// RefreshFlightPartTerminal (overwrite-when-non-empty) so a near-departure
	// terminal CHANGE is captured and alerted on, like gate. Gate is NOT here at
	// all — it's only ever written via RefreshFlightPartGate.
	OriginTerminal string
	DestTerminal   string
	// AircraftType (e.g. "Boeing 777-300ER") is only-fill-empty metadata too,
	// surfaced on the flight tile.
	AircraftType string
}

// BackfillFlightPart writes resolver-supplied metadata only into columns that
// are currently empty so user-typed values are never overwritten — split
// across the tables the data now lives in: IATA/airframe on flight_details,
// coords on plan_parts, notes on the owning plan.
func (s *Store) BackfillFlightPart(ctx context.Context, partID int64, in BackfillPayload) error {
	icao24 := strings.ToLower(strings.TrimSpace(in.ICAO24))
	callsign := strings.ToUpper(strings.TrimSpace(in.Callsign))
	var originLat, originLon, destLat, destLon *float64
	if in.OriginLat != 0 || in.OriginLon != 0 {
		originLat, originLon = &in.OriginLat, &in.OriginLon
	}
	if in.DestLat != 0 || in.DestLon != 0 {
		destLat, destLon = &in.DestLat, &in.DestLon
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck // best-effort rollback on early return

	// flight_details: IATA + airframe (only-fill-empty), mirroring BackfillFlight.
	if _, err := tx.Exec(ctx, `
		UPDATE flight_details SET
			origin_iata     = CASE WHEN origin_iata = '' AND $2 <> '' THEN $2 ELSE origin_iata END,
			dest_iata       = CASE WHEN dest_iata = '' AND $3 <> '' THEN $3 ELSE dest_iata END,
			icao24          = COALESCE(icao24, NULLIF($4, '')),
			callsign        = COALESCE(callsign, NULLIF($5, '')),
			origin_terminal = COALESCE(origin_terminal, NULLIF($6, '')),
			dest_terminal   = COALESCE(dest_terminal, NULLIF($7, '')),
			aircraft_type   = COALESCE(aircraft_type, NULLIF($8, ''))
		WHERE plan_part_id = $1`,
		partID, strings.ToUpper(in.OriginIATA), strings.ToUpper(in.DestIATA),
		icao24, callsign,
		strings.TrimSpace(in.OriginTerminal), strings.TrimSpace(in.DestTerminal),
		strings.TrimSpace(in.AircraftType)); err != nil {
		return err
	}

	// plan_parts: coords (only-fill-empty) + the same start/end labels the
	// migration seeded from origin/dest IATA + notes lands on the plan.
	if _, err := tx.Exec(ctx, `
		UPDATE plan_parts SET
			start_lat   = COALESCE(start_lat, $2),
			start_lon   = COALESCE(start_lon, $3),
			end_lat     = COALESCE(end_lat, $4),
			end_lon     = COALESCE(end_lon, $5),
			updated_at  = NOW()
		WHERE id = $1`,
		partID, originLat, originLon, destLat, destLon); err != nil {
		return err
	}

	if _, err := tx.Exec(ctx, `
		UPDATE plans SET notes = CASE WHEN notes = '' AND $2 <> '' THEN $2 ELSE notes END,
			updated_at = NOW()
		WHERE id = (SELECT plan_id FROM plan_parts WHERE id = $1)`,
		partID, in.Notes); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// RefreshFlightPartAirframe is the part-keyed counterpart of
// RefreshFlightAirframe: it always bumps last_resolved_at (the resolver
// throttle), and overwrites icao24 / callsign when the supplied values are
// non-empty (empty preserves the existing column). Identical logic, on
// flight_details.
func (s *Store) RefreshFlightPartAirframe(ctx context.Context, partID int64, icao24, callsign string) error {
	icao24 = strings.ToLower(strings.TrimSpace(icao24))
	callsign = strings.ToUpper(strings.TrimSpace(callsign))
	_, err := s.pool.Exec(ctx, `
		UPDATE flight_details SET
			icao24           = COALESCE(NULLIF($2, ''), icao24),
			callsign         = COALESCE(NULLIF($3, ''), callsign),
			last_resolved_at = NOW()
		WHERE plan_part_id = $1`, partID, icao24, callsign)
	return err
}

// MarkFlightPartResolved records that the flight-data provider returned a record
// for this part (flight_details.resolved = true) and upgrades the part's bare
// IATA place labels to the friendly "Name (CODE)" form. The label upgrade is
// guarded so it only replaces a still-bare label (empty, or exactly the bare
// origin/dest code) — a label the user has hand-edited (anything else) is left
// untouched. originCode/destCode are the bare codes to match against;
// originLabel/destLabel are the friendly replacements.
func (s *Store) MarkFlightPartResolved(ctx context.Context, partID int64,
	originCode, originLabel, destCode, destLabel string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck // best-effort rollback on early return

	if _, err := tx.Exec(ctx,
		`UPDATE flight_details SET resolved = true WHERE plan_part_id = $1`, partID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		UPDATE plan_parts SET
			start_label = CASE WHEN start_label = '' OR start_label = $2 THEN $3 ELSE start_label END,
			end_label   = CASE WHEN end_label   = '' OR end_label   = $4 THEN $5 ELSE end_label END,
			updated_at  = NOW()
		WHERE id = $1`,
		partID, originCode, originLabel, destCode, destLabel); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// RefreshFlightPartGate overwrites the departure/arrival gate when the supplied
// value is non-empty (empty preserves the existing column — the provider often
// omits gate before it's assigned, and an omission must not wipe a known gate).
// Gate is UPDATABLE because a gate CHANGE is precisely what the gate-change
// alert detects; the poller reads the pre-refresh gate from the carrier, calls
// this, then diffs. Terminal works the same way via RefreshFlightPartTerminal.
func (s *Store) RefreshFlightPartGate(ctx context.Context, partID int64, originGate, destGate string) error {
	originGate = strings.TrimSpace(originGate)
	destGate = strings.TrimSpace(destGate)
	_, err := s.pool.Exec(ctx, `
		UPDATE flight_details SET
			origin_gate = COALESCE(NULLIF($2, ''), origin_gate),
			dest_gate   = COALESCE(NULLIF($3, ''), dest_gate)
		WHERE plan_part_id = $1`, partID, originGate, destGate)
	return err
}

// RefreshFlightPartTerminal overwrites the departure/arrival terminal when the
// supplied value is non-empty (empty preserves the existing column — the
// provider omits the terminal until assigned, and an omission must not wipe a
// known terminal). Mirrors RefreshFlightPartGate: the terminal is updatable
// because a terminal CHANGE drives the terminal-change alert; the poller reads
// the pre-refresh terminal from the carrier, calls this, then diffs.
func (s *Store) RefreshFlightPartTerminal(ctx context.Context, partID int64, originTerminal, destTerminal string) error {
	originTerminal = strings.TrimSpace(originTerminal)
	destTerminal = strings.TrimSpace(destTerminal)
	_, err := s.pool.Exec(ctx, `
		UPDATE flight_details SET
			origin_terminal = COALESCE(NULLIF($2, ''), origin_terminal),
			dest_terminal   = COALESCE(NULLIF($3, ''), dest_terminal)
		WHERE plan_part_id = $1`, partID, originTerminal, destTerminal)
	return err
}

// RefreshFlightPartBelt overwrites the arrival baggage belt when the supplied
// value is non-empty (empty preserves the existing column — the provider omits
// the belt until it's assigned near arrival, and an omission must not wipe a
// known belt). Mirrors RefreshFlightPartGate: the belt is updatable because a
// belt CHANGE drives the belt-change alert; the poller reads the pre-refresh
// belt from the carrier, calls this, then diffs.
func (s *Store) RefreshFlightPartBelt(ctx context.Context, partID int64, destBelt string) error {
	destBelt = strings.TrimSpace(destBelt)
	_, err := s.pool.Exec(ctx, `
		UPDATE flight_details SET
			dest_baggage_belt = COALESCE(NULLIF($2, ''), dest_baggage_belt)
		WHERE plan_part_id = $1`, partID, destBelt)
	return err
}

// SetFlightPartTerminalStatus records a verdict the provider gave outright,
// rather than one derived from times: a cancellation or a diversion. Only those
// two are accepted, because everything else is derivable and the derivation is
// the single place that ought to decide it.
//
// The write is guarded twice. A flight already cancelled or diverted is not
// rewritten to the other, its story having been told. And a flight with an
// observed touchdown is never contradicted: an aircraft that demonstrably
// landed cannot be cancelled, so a provider record saying so is describing a
// later rotation of the same number rather than the journey that happened.
//
// Note that the second guard is on actual_in, the observed arrival, and not on
// the Arrived status. Arrived is often merely derived from an estimate, and a
// flight cancelled after that derivation ran has to be correctable: keying the
// guard on the label would leave it permanently reported as landed, which is
// the exact falsehood this function exists to prevent.
func (s *Store) SetFlightPartTerminalStatus(ctx context.Context, partID int64, status string) error {
	if status != "Cancelled" && status != "Diverted" {
		return fmt.Errorf("store: %q is not a terminal flight status", status)
	}
	_, err := s.pool.Exec(ctx, `
		UPDATE flight_details SET flight_status = $2
		WHERE plan_part_id = $1
		  AND flight_status NOT IN ('Cancelled', 'Diverted')
		  AND actual_in IS NULL`, partID, status)
	return err
}

// ReinstateFlightPart undoes a cancellation the provider has withdrawn, by
// moving a Cancelled part back to Scheduled for RefreshFlightPartStatus to
// re-derive from its times. Nothing else is touched: a part in any other status
// is left alone, Diverted included, since a diversion is reported in flight and
// is not something a provider takes back.
func (s *Store) ReinstateFlightPart(ctx context.Context, partID int64) error {
	_, err := s.pool.Exec(ctx, `
		UPDATE flight_details SET flight_status = 'Scheduled'
		WHERE plan_part_id = $1 AND flight_status = 'Cancelled'`, partID)
	return err
}

// RefreshFlightPartDeparture stores the live departure times: the airline's
// revised off-block estimate and the observed wheels-off. The mirror of
// RefreshFlightPartArrival. The estimate is replaced outright, so one the
// provider stops sending is cleared; the actual, once set, is never cleared.
func (s *Store) RefreshFlightPartDeparture(ctx context.Context, partID int64, estimatedOut, actualOut *time.Time) error {
	_, err := s.pool.Exec(ctx, `
		UPDATE flight_details SET
			estimated_out = $2,
			actual_out    = COALESCE($3, actual_out)
		WHERE plan_part_id = $1`, partID, estimatedOut, actualOut)
	return err
}

// RefreshFlightPartArrival stores the live arrival times. The estimate is
// replaced outright, so one the provider stops sending is cleared; the actual,
// once set, is never cleared (a nil leaves it alone).
//
// These are what let a late flight be recognised as late: the derived status
// keys off the arrival we actually expect rather than the timetabled one, so a
// revision pushes back the moment the part is declared Arrived and drops out
// of the poll set.
func (s *Store) RefreshFlightPartArrival(ctx context.Context, partID int64, estimatedIn, actualIn *time.Time) error {
	_, err := s.pool.Exec(ctx, `
		UPDATE flight_details SET
			estimated_in = $2,
			actual_in    = COALESCE($3, actual_in)
		WHERE plan_part_id = $1`, partID, estimatedIn, actualIn)
	return err
}

// RefreshFlightPartSchedule overwrites the scheduled departure/arrival from the
// resolver whilst the flight is still unconfirmed (resolved = false), and moves
// the part's own starts_at/ends_at with it in the same statement. An
// unconfirmed schedule is provisional (extracted from an email, or hand-typed)
// and the provider is authoritative, so we correct it, including a complete
// schedule that turned out to differ from the published one. Once a flight is
// provider-confirmed (resolved = true) its schedule is frozen as the delay
// baseline and neither table is touched; live changes then flow through
// estimated/actual.
//
// The provider's times are true instants, so a zoneless end that was floating
// (its digits read as wall-clock time) becomes unknown, whilst an end with a
// zone keeps its source. The poller is the only caller, and guards on
// ScheduledIn.After(ScheduledOut) first, so it never writes a degenerate
// schedule. The plan-part edit path uses SyncFlightDetailSchedule instead.
func (s *Store) RefreshFlightPartSchedule(ctx context.Context, partID int64, out, in time.Time) error {
	// One statement rather than a transaction: the poller calls this on every
	// tick, and for a confirmed flight the guard matches nothing, so a
	// transaction would end in a ROLLBACK each time and swamp the database's
	// rollback rate.
	_, err := s.pool.Exec(ctx, `
		WITH fd AS (
			UPDATE flight_details SET scheduled_out = $2, scheduled_in = $3
			WHERE plan_part_id = $1 AND resolved = false
			RETURNING plan_part_id
		)
		UPDATE plan_parts SET
			starts_at = $2,
			ends_at   = $3,
			start_tz_source = CASE WHEN start_tz = '' THEN 'unknown' ELSE start_tz_source END,
			end_tz_source   = CASE WHEN end_tz = '' THEN 'unknown' ELSE end_tz_source END,
			updated_at = NOW()
		WHERE id IN (SELECT plan_part_id FROM fd)`, partID, out, in)
	return err
}

// SyncFlightDetailSchedule copies a traveller's edited times into an
// unconfirmed flight's scheduled_out/scheduled_in (resolved = false; a
// provider-confirmed schedule is the delay baseline and is left alone). It
// writes flight_details only and must not touch plan_parts, nor turn its
// floating ends unknown as RefreshFlightPartSchedule does. It copies the times
// it is given as they stand, so a caller holding floating wall-clock digits
// must anchor them in the airport's zone first (syncFlightSchedule does, where
// an airport zone exists); an end with no known zone has its digits copied, as
// the column is NOT NULL. An arrival equal to the departure is a legitimate "no
// arrival known" and is stored as given.
func (s *Store) SyncFlightDetailSchedule(ctx context.Context, partID int64, out, in time.Time) error {
	_, err := s.pool.Exec(ctx, `
		UPDATE flight_details SET scheduled_out = $2, scheduled_in = $3
		WHERE plan_part_id = $1 AND resolved = false`, partID, out, in)
	return err
}

// arrivalSlipCap bounds how far a live arrival time may push the moment a part
// is declared Arrived. Without it a stale revision (the provider quotes a new
// arrival, then loses coverage and never updates it again) would hold the part
// non-terminal, and so in the poll set, indefinitely. A flight running more
// than this far behind has in practice been rescheduled rather than delayed.
const arrivalSlipCap = "12 hours"

// departureSlipCap bounds how far an ESTIMATED departure may push the moment
// the no-arrival cap below starts counting from. It mirrors arrivalSlipCap and
// exists for the same reason: a revision that is never updated again would
// otherwise hold the part non-terminal indefinitely, which is precisely what
// that cap is there to stop. It deliberately does not apply to an observed
// wheels-off, which is a fact rather than a revision: a flight that really did
// leave twenty hours late gets its full day from when it actually left.
const departureSlipCap = "12 hours"

// noArrivalCap bounds how long a part whose schedule carries no real arrival
// time — a manual add of just a flight number and a departure, where
// scheduled_in is stored equal to scheduled_out — may stay non-terminal. The
// arrival branches below can never fire for such a part: the live one needs a
// live time, and the timetable one insists on an arrival strictly after the
// departure. Without this it is declared Enroute the moment its departure
// passes and stays that way for ever, sitting in the poll set and, when the
// provider has no record of it either, costing a resolver call on every tick.
// Past this cap the flight has certainly either operated or not, and nothing
// further is coming to tell us which; it is comfortably longer than the longest
// scheduled commercial flight.
const noArrivalCap = "24 hours"

// flightArrivalSQL is the SQL for timing.Effective's arrival over the
// flight_details columns, each prefixed with p ("" or "fd."): the observed
// touchdown; else the provider's estimate, but only one after the effective
// departure; else, when the timetable has a real arrival (strictly after its
// departure), that arrival moved later by a positive off-block delay; else the
// timetabled arrival. It is NULL where Effective reports no arrival at all.
// The comparisons rely on NULL never satisfying a WHEN, so a missing estimate
// falls through to the next arm.
func flightArrivalSQL(p string) string {
	return `CASE
		WHEN ` + p + `actual_in IS NOT NULL THEN ` + p + `actual_in
		WHEN ` + p + `estimated_in > ` + flightDepartureSQL(p) + ` THEN ` + p + `estimated_in
		WHEN ` + p + `scheduled_in > ` + p + `scheduled_out
			AND ` + p + `estimated_out > ` + p + `scheduled_out
			THEN ` + p + `scheduled_in + (` + p + `estimated_out - ` + p + `scheduled_out)
		WHEN ` + p + `scheduled_in > ` + p + `scheduled_out THEN ` + p + `scheduled_in
	END`
}

// flightDepartureSQL is timing.Effective's departure: wheels-off, else the
// off-block estimate, else the timetable.
func flightDepartureSQL(p string) string {
	return `COALESCE(` + p + `actual_out, ` + p + `estimated_out, ` + p + `scheduled_out)`
}

// RefreshFlightPartStatus re-derives flight_status from the flight's times,
// preserving terminal Cancelled / Diverted, and bumps last_polled_at.
//
// Arrival is judged against timing.Effective's arrival (flightArrivalSQL), so
// a flight running late stays Enroute past its scheduled arrival and keeps
// being polled instead of being declared Arrived whilst it is still in the
// air. That holds after the provider withdraws its arrival estimate, too: a
// departure that is still delayed moves the expected arrival with it. With no
// live times the expression collapses to scheduled_in and the behaviour is
// exactly the timetable-only one this replaced.
func (s *Store) RefreshFlightPartStatus(ctx context.Context, partID int64) error {
	arrival := flightArrivalSQL("")
	_, err := s.pool.Exec(ctx, `
		UPDATE flight_details SET
			flight_status = CASE
				WHEN flight_status IN ('Cancelled', 'Diverted') THEN flight_status
				-- The effective arrival, capped so a stale revision (an arrival
				-- estimate, or a departure estimate the derived arrival moves
				-- with) can't hold the part open forever. An observed arrival
				-- counts even on a part whose typed-in schedule never had an
				-- arrival time; the timetable arms only count a real arrival
				-- (strictly after departure), since a manually-entered flight
				-- with no arrival time stores scheduled_in == scheduled_out and
				-- would otherwise flip to Arrived a minute past its scheduled
				-- departure, before takeoff. An arrival estimate at or before
				-- the departure is ignored, as timing.Effective ignores it.
				WHEN (`+arrival+`) IS NOT NULL
					AND NOW() > LEAST(`+arrival+`,
						scheduled_in + INTERVAL '`+arrivalSlipCap+`')
					THEN 'Arrived'
				-- No arrival known at all, so the branch above can never fire.
				-- Counted from the departure we actually expect, not the
				-- timetabled one, so a flight held on stand through a long
				-- delay isn't declared over before it has left; capped, so a
				-- revision that stops being updated can't hold the part open
				-- for ever. Long enough past that departure that the flight is
				-- over however it went.
				WHEN (`+arrival+`) IS NULL
					AND NOW() > COALESCE(
						-- An observed wheels-off is a fact, never capped.
						actual_out,
						-- An estimate can go stale and never be revised again,
						-- so bound how far it may push the baseline. The CASE
						-- is load-bearing: LEAST ignores NULLs, so without it a
						-- part with no estimate at all would take the capped
						-- arm and wait departureSlipCap longer than it should.
						CASE WHEN estimated_out IS NOT NULL THEN
							LEAST(estimated_out, scheduled_out + INTERVAL '`+departureSlipCap+`')
						END,
						scheduled_out)
						+ INTERVAL '`+noArrivalCap+`' THEN 'Arrived'
				-- Departure, judged the same way round as arrival: the
				-- aircraft, not the timetable. An observed wheels-off settles
				-- it outright; failing that the airline's revised off-block
				-- time, so a flight held on stand through a rolling delay
				-- stays Scheduled instead of being declared airborne the
				-- moment its timetabled departure slid past. An estimate the
				-- provider has withdrawn no longer claims a delay, so the
				-- timetable decides again. With no live times this collapses
				-- to scheduled_out and the behaviour is exactly the
				-- timetable-only one it replaced. An estimate earlier than
				-- the timetable does not bring the flip forward: airlines
				-- publish them for flights that still leave on time, so
				-- until an observed wheels-off says otherwise the timetable
				-- holds (GREATEST ignores a NULL estimate).
				WHEN NOW() >= COALESCE(actual_out,
						GREATEST(estimated_out, scheduled_out))
					THEN 'Enroute'
				ELSE 'Scheduled'
			END,
			last_polled_at = NOW()
		WHERE plan_part_id = $1`, partID)
	return err
}

// ----- Convergence view (spec §7) -----

// TrackerPart is one labelled trackable plan_part for the convergence view. It
// is intentionally flat — the tracker is a read view with no leaderboard /
// ranking, just the fields the front end needs to plot a labelled marker. The
// latest position is attached by the caller via LatestPositions(part_id).
type TrackerPart struct {
	PlanPartID  int64
	PlanID      int64
	TripID      int64
	OwnerID     *int64
	Title       string
	Status      string // the rich flight_status enum
	EffectiveAt time.Time
	Ident       string
	DestIATA    string
	// LastPolledAt is the poll-loop heartbeat for the part; carried so the
	// SSE broadcast can refresh the flight card's "Last polled" freshness in
	// place (otherwise the FE shows the value from the last full HTTP fetch).
	LastPolledAt *time.Time
}

// trackerVisible is the spec §4 plan-visibility predicate for the tracker
// queries. $1 = viewerID; it correlates pl/t to the outer row. It is built from
// planVisibleExpr (the single source of truth in plans.go) so the tracker gate
// can never drift from the canonical rule again — previously this was a
// hand-copied fragment that had fallen behind, gating on a stale
// trip-member-only rule that omitted the friend check and the passenger /
// share_all_friends grants.
var trackerVisible = planVisibleExpr("pl", "t", "$1")

// effectiveArrival is the tracker's arrival for windowing and ordering flight
// parts: timing.Effective's arrival (flightArrivalSQL) wherever Effective
// reports one. Where it reports none (a departure-only flight with no usable
// estimate) it falls back to scheduled_in, which such a part stores equal to
// its departure, so the part still sits in the window at the time it leaves.
// That fallback is the one place it departs from the Go rule.
var effectiveArrival = `COALESCE(` + flightArrivalSQL("fd.") + `, fd.scheduled_in)`

// effectiveDeparture is timing.Effective's departure; it's what the tracker
// reports as the part's effective_at so the front end sorts uniformly.
var effectiveDeparture = flightDepartureSQL("fd.")

// flightPartTitle labels one flight leg. A plan holding a single leg is titled
// by the plan, so a hand-edited title still shows; a plan holding several is
// not, because a round trip's title names only its outbound flight (the email
// ingest builds "OS962 ARN ↔ VIE" from the outbound number and a two-way
// route), and stamping that on every leg captions the homebound flight with
// the outbound's number. Each leg of a multi-leg plan is therefore titled by
// its own flight number, which is what identifies it; the route beneath the
// title already gives the direction.
const flightPartTitle = `CASE WHEN (SELECT count(*) FROM plan_parts sib
		WHERE sib.plan_id = pl.id) > 1 THEN fd.ident
	ELSE COALESCE(NULLIF(pl.title, ''), fd.ident) END`

// ConvergenceParts returns every flight part the viewer may see (spec §4 gate)
// whose effective arrival falls within [from, to], newest-arriving last. When
// tag is non-empty, results are restricted to trips carrying that (normalised)
// tag. No ranking — the front end plots the markers itself (spec §7). Dismissed
// parts are excluded. The caller attaches latest positions via LatestPositions.
func (s *Store) ConvergenceParts(ctx context.Context, viewerID int64, from, to time.Time, tag string) ([]*TrackerPart, error) {
	args := []any{viewerID, from, to}
	q := `SELECT part.id, pl.id, pl.trip_id, pl.created_by,
		` + flightPartTitle + ` AS title,
		fd.flight_status, ` + effectiveDeparture + `, fd.ident, fd.dest_iata
		FROM plan_parts part
		JOIN flight_details fd ON fd.plan_part_id = part.id
		JOIN plans pl ON pl.id = part.plan_id
		JOIN trips t ON t.id = pl.trip_id
		WHERE pl.type = 'flight'
		  AND part.dismissed_at IS NULL
		  AND ` + effectiveArrival + ` BETWEEN $2 AND $3
		  AND ` + trackerVisible
	if norm := normalizeTag(tag); norm != "" {
		args = append(args, norm)
		q += ` AND EXISTS (SELECT 1 FROM trip_tags tt
		                   WHERE tt.trip_id = pl.trip_id AND tt.label_norm = $4)`
	}
	q += ` ORDER BY ` + effectiveArrival + ` ASC`
	rows, err := s.pool.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*TrackerPart
	for rows.Next() {
		var tp TrackerPart
		if err := rows.Scan(&tp.PlanPartID, &tp.PlanID, &tp.TripID, &tp.OwnerID,
			&tp.Title, &tp.Status, &tp.EffectiveAt, &tp.Ident, &tp.DestIATA); err != nil {
			return nil, err
		}
		out = append(out, &tp)
	}
	return out, rows.Err()
}

// ConvergencePartsAll returns every mappable (has at least one geocoded
// endpoint), viewer-visible (spec §4 gate), non-dismissed part of any type whose
// window overlaps [from, to], across trips, optionally scoped to a tag. It backs
// the unified map+list view (PRD §6.5/§11): flights are windowed by effective
// arrival (matching ConvergenceParts), every other type by its start/end span
// (matching ConvergenceMarkers). Ordered by start time so the list reads
// chronologically. The caller loads each part's type detail + flight positions.
func (s *Store) ConvergencePartsAll(ctx context.Context, viewerID int64, from, to time.Time, tag string) ([]*PlanPart, error) {
	args := []any{viewerID, from, to}
	q := `SELECT ` + planPartColumns + `
		FROM plan_parts part
		JOIN plans pl ON pl.id = part.plan_id
		JOIN trips t ON t.id = pl.trip_id
		LEFT JOIN flight_details fd ON fd.plan_part_id = part.id
		WHERE part.dismissed_at IS NULL
		  AND (part.start_lat IS NOT NULL OR part.end_lat IS NOT NULL)
		  AND (
		    (pl.type = 'flight' AND ` + effectiveArrival + ` BETWEEN $2 AND $3)
		    OR (pl.type <> 'flight' AND part.starts_at <= $3
		        AND COALESCE(part.ends_at, part.starts_at) >= $2)
		  )
		  AND ` + trackerVisible
	if norm := normalizeTag(tag); norm != "" {
		args = append(args, norm)
		q += ` AND EXISTS (SELECT 1 FROM trip_tags tt
		                   WHERE tt.trip_id = pl.trip_id AND tt.label_norm = $4)`
	}
	q += ` ORDER BY part.starts_at ASC`
	rows, err := s.pool.Query(ctx, q, args...)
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

// TrackerMarker is a non-flight, addressed part with coordinates that falls in
// the tracker window — plotted as a static marker beside the flight tracks.
// Either endpoint may carry coordinates (e.g. a taxi has both).
type TrackerMarker struct {
	PlanPartID int64
	TripID     int64
	Type       string
	Title      string
	StartLabel string
	StartLat   *float64
	StartLon   *float64
	EndLabel   string
	EndLat     *float64
	EndLon     *float64
	// Times + tz of each endpoint, so the map tooltip can show a local time.
	StartsAt time.Time
	EndsAt   *time.Time
	StartTz  string
	EndTz    string
}

// ConvergenceMarkers returns the viewer-visible non-flight parts whose span
// overlaps [from, to] and that have at least one geocoded endpoint, optionally
// scoped to a tag — the venue overlay for the tracker map. Mirrors the
// visibility + tag scoping of ConvergenceParts.
func (s *Store) ConvergenceMarkers(ctx context.Context, viewerID int64, from, to time.Time, tag string) ([]*TrackerMarker, error) {
	args := []any{viewerID, from, to}
	q := `SELECT part.id, pl.trip_id, pl.type,
		COALESCE(NULLIF(pl.title, ''), part.start_label) AS title,
		part.start_label, part.start_lat, part.start_lon,
		part.end_label, part.end_lat, part.end_lon,
		part.starts_at, part.ends_at, part.start_tz, part.end_tz
		FROM plan_parts part
		JOIN plans pl ON pl.id = part.plan_id
		JOIN trips t ON t.id = pl.trip_id
		WHERE pl.type <> 'flight'
		  AND part.dismissed_at IS NULL
		  AND (part.start_lat IS NOT NULL OR part.end_lat IS NOT NULL)
		  AND part.starts_at <= $3
		  AND COALESCE(part.ends_at, part.starts_at) >= $2
		  AND ` + trackerVisible
	if norm := normalizeTag(tag); norm != "" {
		args = append(args, norm)
		q += ` AND EXISTS (SELECT 1 FROM trip_tags tt
		                   WHERE tt.trip_id = pl.trip_id AND tt.label_norm = $4)`
	}
	q += ` ORDER BY part.starts_at ASC`
	rows, err := s.pool.Query(ctx, q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*TrackerMarker
	for rows.Next() {
		var m TrackerMarker
		if err := rows.Scan(&m.PlanPartID, &m.TripID, &m.Type, &m.Title,
			&m.StartLabel, &m.StartLat, &m.StartLon,
			&m.EndLabel, &m.EndLat, &m.EndLon,
			&m.StartsAt, &m.EndsAt, &m.StartTz, &m.EndTz); err != nil {
			return nil, err
		}
		out = append(out, &m)
	}
	return out, rows.Err()
}

// TrackerPartByID returns the convergence row for a single visible flight part,
// or ErrNotFound when the viewer can't see it / it isn't a flight part. Backs
// the focused single-flight view and the poller's SSE publish.
func (s *Store) TrackerPartByID(ctx context.Context, viewerID, partID int64) (*TrackerPart, error) {
	var tp TrackerPart
	err := s.pool.QueryRow(ctx, `
		SELECT part.id, pl.id, pl.trip_id, pl.created_by,
			`+flightPartTitle+` AS title,
			fd.flight_status, `+effectiveDeparture+`, fd.ident, fd.dest_iata
		FROM plan_parts part
		JOIN flight_details fd ON fd.plan_part_id = part.id
		JOIN plans pl ON pl.id = part.plan_id
		JOIN trips t ON t.id = pl.trip_id
		WHERE part.id = $2 AND pl.type = 'flight' AND `+trackerVisible,
		viewerID, partID).Scan(&tp.PlanPartID, &tp.PlanID, &tp.TripID, &tp.OwnerID,
		&tp.Title, &tp.Status, &tp.EffectiveAt, &tp.Ident, &tp.DestIATA)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &tp, nil
}

// TrackerPartRow returns the convergence row for a flight part WITHOUT a
// visibility gate — for trusted server-side callers (the poller) that apply
// per-recipient visibility separately on the broadcast. ErrNotFound when the
// part is missing or isn't a flight part.
func (s *Store) TrackerPartRow(ctx context.Context, partID int64) (*TrackerPart, error) {
	var tp TrackerPart
	err := s.pool.QueryRow(ctx, `
		SELECT part.id, pl.id, pl.trip_id, pl.created_by,
			`+flightPartTitle+` AS title,
			fd.flight_status, `+effectiveDeparture+`, fd.ident, fd.dest_iata,
			fd.last_polled_at
		FROM plan_parts part
		JOIN flight_details fd ON fd.plan_part_id = part.id
		JOIN plans pl ON pl.id = part.plan_id
		WHERE part.id = $1 AND pl.type = 'flight'`,
		partID).Scan(&tp.PlanPartID, &tp.PlanID, &tp.TripID, &tp.OwnerID,
		&tp.Title, &tp.Status, &tp.EffectiveAt, &tp.Ident, &tp.DestIATA,
		&tp.LastPolledAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &tp, nil
}

// TaggedTripSpan returns the [min(starts_at), max(ends_at)] span across the
// parts of the visible trips carrying tag (spec §7: the tag-derived default
// convergence window). ok is false when the viewer can see no such parts, so
// the caller falls back to the explicit/default window.
func (s *Store) TaggedTripSpan(ctx context.Context, viewerID int64, tag string) (from, to time.Time, ok bool, err error) {
	norm := normalizeTag(tag)
	if norm == "" {
		return time.Time{}, time.Time{}, false, nil
	}
	var minStart, maxEnd *time.Time
	err = s.pool.QueryRow(ctx, `
		SELECT MIN(part.starts_at), MAX(COALESCE(part.ends_at, part.starts_at))
		FROM plan_parts part
		JOIN plans pl ON pl.id = part.plan_id
		JOIN trips t ON t.id = pl.trip_id
		WHERE part.dismissed_at IS NULL
		  AND EXISTS (SELECT 1 FROM trip_tags tt
		              WHERE tt.trip_id = pl.trip_id AND tt.label_norm = $2)
		  AND `+trackerVisible,
		viewerID, norm).Scan(&minStart, &maxEnd)
	if err != nil {
		return time.Time{}, time.Time{}, false, err
	}
	if minStart == nil || maxEnd == nil {
		return time.Time{}, time.Time{}, false, nil
	}
	return *minStart, *maxEnd, true, nil
}
