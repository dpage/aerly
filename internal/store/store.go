// Package store contains the typed pgx queries used by the HTTP and poller layers.
package store

import (
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/dpage/aerly/internal/timing"
)

type Store struct {
	pool *pgxpool.Pool
}

func New(pool *pgxpool.Pool) *Store {
	return &Store{pool: pool}
}

// Pool returns the underlying connection pool. Intended for cross-package
// test setup that needs direct SQL access — production code should use
// the typed query methods on *Store instead.
func (s *Store) Pool() *pgxpool.Pool { return s.pool }

type User struct {
	ID          int64
	Username    string
	Name        string
	AvatarURL   string
	IsSuperuser bool
	IsActive    bool
	HomeAddress string
	// PaperSize is the user's preferred page size for the PDF itinerary export,
	// either "a4" (the default) or "letter". Stored per-user so the formatter
	// can pick page dimensions without prompting on every download.
	PaperSize string
	// HomeTZ is the user's home IANA zone, or "" when unset.
	HomeTZ string
	// HideExplore / HideMaps let the user hide features they don't use: the
	// Explore feature (its trip tab + the accommodation-tile button) and the
	// map features (the trip Map tab + the global tracker). Both default false.
	HideExplore bool
	HideMaps    bool
	// RideServices lists the ride-hailing services ("uber", "lyft") the user has
	// opted to see in a plan's Directions menu. Empty by default.
	RideServices []string
	// HiddenMapServices lists the maps apps ("apple", "google", "waze") the
	// user has turned off in a plan's Directions menu. Empty by default.
	HiddenMapServices []string
	// HomeLat / HomeLon are the user's optionally-pinned home coordinates. Nil
	// when unset; when present they override geocoding of the home address so a
	// "from home" plan plots exactly. Only ever exposed to the user themselves.
	HomeLat     *float64
	HomeLon     *float64
	LastLoginAt *time.Time
	CreatedAt   time.Time
	UpdatedAt   time.Time
	// SessionVersion is the user's session epoch. It is embedded in every
	// session cookie issued for them; bumping it (BumpSessionVersion) makes all
	// previously-issued sessions fail verification — stateless "log out
	// everywhere" with no server-side session store.
	SessionVersion int
}

// UserIdentity links a user to one external OAuth identity. A user may have
// multiple rows (e.g. linked GitHub + Google), keyed by (Provider, ProviderUserID).
type UserIdentity struct {
	ID             int64
	UserID         int64
	Provider       string
	ProviderUserID string
	CreatedAt      time.Time
	LastUsedAt     *time.Time
}

// Times returns the flight's timetable and provider times, for
// timing.Effective.
func (f *Flight) Times() timing.FlightTimes {
	return timing.FlightTimes{
		ScheduledOut: f.ScheduledOut,
		ScheduledIn:  f.ScheduledIn,
		EstimatedOut: f.EstimatedOut,
		EstimatedIn:  f.EstimatedIn,
		ActualOut:    f.ActualOut,
		ActualIn:     f.ActualIn,
		StartSource:  timing.Source(f.StartTZSource),
	}
}

type Flight struct {
	ID           int64
	Ident        string
	ScheduledOut time.Time
	ScheduledIn  time.Time
	EstimatedOut *time.Time
	EstimatedIn  *time.Time
	ActualOut    *time.Time
	ActualIn     *time.Time
	OriginIATA   string
	OriginLat    *float64
	OriginLon    *float64
	DestIATA     string
	DestLat      *float64
	DestLon      *float64
	Status       string
	ICAO24       *string
	// Callsign is the ICAO radio identifier (e.g. "DLH493") used by the
	// aircraft's transponder. Populated by the resolver alongside ICAO24
	// once an airframe has been assigned to the leg; NULL until then.
	Callsign     *string
	LastPolledAt *time.Time
	// LastResolvedAt records the most recent successful or attempted
	// resolver call for this flight. The poller uses it to throttle
	// late-refresh attempts so we don't hammer AeroDataBox every tick.
	LastResolvedAt *time.Time
	CreatedBy      *int64
	Notes          string
	// StartTZSource is the part's stored start_tz_source, which tells
	// timing.Effective whether the timetable is floating digits.
	StartTZSource string
	// Gate / terminal as last resolved from the airline-data provider. Gate is
	// UPDATABLE (it changes; a change to a new non-empty value drives a
	// gate-change alert); terminal is only-fill-empty backfilled metadata.
	// Empty string when unknown / not yet resolved.
	OriginGate     string
	DestGate       string
	OriginTerminal string
	DestTerminal   string
	// DestBaggageBelt is the arrival baggage belt/carousel as last resolved.
	// Live and updatable like gate (a change to a new non-empty value drives a
	// belt-change alert). Arrival-only; empty when unknown / not yet resolved.
	DestBaggageBelt string
	// Resolved is true once the flight-data provider has confirmed this flight.
	// When false the poller may still correct the schedule; once true the
	// schedule is frozen as the delay baseline and will not be overwritten.
	Resolved bool
	// IsPublic makes the flight visible to every authenticated user,
	// independent of the creator / passenger / share-list membership.
	IsPublic  bool
	CreatedAt time.Time
	UpdatedAt time.Time
}

type Position struct {
	FlightID      int64
	Ts            time.Time
	Lat           float64
	Lon           float64
	AltitudeFt    *int32
	GroundspeedKt *int32
	HeadingDeg    *int16
	IsEstimated   bool
}

// UserEmail is a verified or pending email address belonging to a user.
type UserEmail struct {
	ID           int64
	UserID       int64
	Address      string
	Verified     bool
	VerifyToken  *string
	VerifySentAt *time.Time
	VerifiedAt   *time.Time
	CreatedAt    time.Time
	// IsPrimary marks the single address that user-facing notifications
	// (share alerts, friend requests) are sent to.
	IsPrimary bool
}

// EmailIngest records the outcome of processing one forwarded email.
type EmailIngest struct {
	ID            int64
	ReceivedAt    time.Time
	MessageID     *string
	FromAddress   string
	Subject       string
	DKIMPass      bool
	UserID        *int64
	Status        string
	FlightsAdded  int
	FlightsFailed int
	Error         string
}
