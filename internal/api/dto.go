// Package api holds the JSON DTOs shared by the HTTP handlers and the poller's
// SSE broadcasts. Keeping them out of the handlers package avoids the poller
// having to import handlers (a cyclic-ish dependency in spirit).
package api

import (
	"time"

	"github.com/dpage/aerly/internal/store"
	"github.com/dpage/aerly/internal/timing"
)

// TimeBlockDTO is one end's time as the client should show it: the instant,
// the zone it is quoted in, how sure that zone is, the place the label names,
// where the time came from, and its delay against the timetable.
type TimeBlockDTO struct {
	At       time.Time `json:"at"`
	TZ       string    `json:"tz"`
	TZSource string    `json:"tz_source"`
	Place    string    `json:"place"`
	Kind     string    `json:"kind"`
	DelayMin int       `json:"delay_min"`
}

// newTimeBlock builds a block. The place is named only when there is a zone to
// quote it in: a floating or unknown zone leaves it empty, because the client
// shows "needs a time zone" there and a city would contradict that. A floating
// end's timetable times are never given a zone either, whatever the caller
// supplied: a scheduled time is wall-clock digits written as UTC, and a derived
// one is those digits moved by the delay, so a zone beside either would label
// the wrong moment, and they stay "floating". A provider estimate or actual is
// a true instant whatever the timetable beside it, so it is not floating: with
// the airport zone the caller found it is "confirmed", and without one it is
// "unknown" (shown in the viewer's zone), as the poller's departureZone does.
func newTimeBlock(end timing.End, tz, src, iata string) TimeBlockDTO {
	if src == string(timing.Floating) {
		switch {
		case end.Kind == timing.Scheduled || end.Kind == timing.Derived:
			tz = ""
		case tz != "":
			src = string(timing.Confirmed)
		default:
			src = string(timing.Unknown)
		}
	}
	place := ""
	if tz != "" {
		place = timing.PlaceName(tz, iata)
	}
	return TimeBlockDTO{
		At:       end.At,
		TZ:       tz,
		TZSource: src,
		Place:    place,
		Kind:     string(end.Kind),
		DelayMin: int(end.Delay / time.Minute),
	}
}

// CoordsDTO is a resolved latitude/longitude pair.
type CoordsDTO struct {
	Lat float64 `json:"lat"`
	Lon float64 `json:"lon"`
}

// ResolvedLocationDTO is a location resolved from a pasted Maps URL.
// NeedsConfirmation is true when the coordinates were geocoded from the
// link's text rather than read from the link itself, in which case the
// client must show Label and let the user accept or reject it before pinning.
type ResolvedLocationDTO struct {
	Lat               float64 `json:"lat"`
	Lon               float64 `json:"lon"`
	Label             string  `json:"label,omitempty"`
	NeedsConfirmation bool    `json:"needs_confirmation,omitempty"`
}

type UserDTO struct {
	ID          int64  `json:"id"`
	Username    string `json:"username"`
	Name        string `json:"name"`
	AvatarURL   string `json:"avatar_url"`
	IsSuperuser bool   `json:"is_superuser"`
	IsActive    bool   `json:"is_active"`
	HasLoggedIn bool   `json:"has_logged_in"`
	HomeAddress string `json:"home_address"`
	// PaperSize is the PDF-itinerary page-size preference ("a4"/"letter"). Like
	// HomeAddress it is only populated by ToSelfUserDTO — other viewers have no
	// use for it and never receive it.
	PaperSize string `json:"paper_size,omitempty"`
	// HideExplore / HideMaps are the user's feature-hiding preferences, only
	// populated by ToSelfUserDTO (the account owner's own record).
	HideExplore bool `json:"hide_explore,omitempty"`
	HideMaps    bool `json:"hide_maps,omitempty"`
	// RideServices lists the ride-hailing services the user has opted in to
	// for Directions links. Self-only, like the feature-hiding preferences.
	RideServices []string `json:"ride_services,omitempty"`
	// HiddenMapServices lists the maps apps the user has turned off in the
	// Directions menu. Self-only, like the other Directions preferences.
	HiddenMapServices []string `json:"hidden_map_services,omitempty"`
	// HomeLat / HomeLon are the user's pinned home coordinates (nil when unset).
	// Self-only, like HomeAddress.
	HomeLat *float64 `json:"home_lat,omitempty"`
	HomeLon *float64 `json:"home_lon,omitempty"`
	// HomeTZ is the user's home IANA zone. Self-only, like HomeAddress.
	HomeTZ      string     `json:"home_tz,omitempty"`
	LastLoginAt *time.Time `json:"last_login_at,omitempty"`
}

// ToUserDTO projects a user for the shared directory: the listing at
// GET /api/users and the owner/passenger blocks embedded in trip, plan and
// tracker responses. It deliberately OMITS home_address — that is private PII
// only the user themselves (and never other viewers) should receive; use
// ToSelfUserDTO for the /api/me endpoints that return it to the account owner.
func ToUserDTO(u *store.User) UserDTO {
	return UserDTO{
		ID:          u.ID,
		Username:    u.Username,
		Name:        u.Name,
		AvatarURL:   u.AvatarURL,
		IsSuperuser: u.IsSuperuser,
		IsActive:    u.IsActive,
		// A user has "logged in" once any provider has linked an identity
		// to them, which last_login_at tracks.
		HasLoggedIn: u.LastLoginAt != nil,
		LastLoginAt: u.LastLoginAt,
	}
}

// ToSelfUserDTO is ToUserDTO plus the caller's own home_address. Only ever
// used for the authenticated user's own record (GET/PATCH /api/me) so the
// home address is never leaked to other viewers.
func ToSelfUserDTO(u *store.User) UserDTO {
	dto := ToUserDTO(u)
	dto.HomeAddress = u.HomeAddress
	dto.PaperSize = u.PaperSize
	dto.HideExplore = u.HideExplore
	dto.HideMaps = u.HideMaps
	dto.HomeLat = u.HomeLat
	dto.HomeLon = u.HomeLon
	dto.HomeTZ = u.HomeTZ
	dto.RideServices = u.RideServices
	dto.HiddenMapServices = u.HiddenMapServices
	return dto
}

// ToDirectoryUserDTO projects only the identity fields any authenticated user
// may see for the friend/passenger pickers. It OMITS the admin/activity
// metadata (is_superuser, is_active, has_logged_in, last_login_at) that
// ToUserDTO carries: those are only needed by the superuser AdminDialog, and
// exposing them to every user leaks who the privileged accounts are and their
// login activity. Callers serving the directory to a non-superuser should use
// this; superuser admin views use ToUserDTO.
func ToDirectoryUserDTO(u *store.User) UserDTO {
	return UserDTO{
		ID:        u.ID,
		Username:  u.Username,
		Name:      u.Name,
		AvatarURL: u.AvatarURL,
	}
}

// AutoShareDTO is one entry in a user's "always share with" defaults: the
// target user and the role they're auto-granted on every new trip the owner
// creates. Role is "viewer", "editor", or "passenger".
type AutoShareDTO struct {
	UserID int64  `json:"user_id"`
	Role   string `json:"role"`
}

// ToAutoShareDTOs projects a user's auto-share defaults for the wire.
func ToAutoShareDTOs(shares []store.AutoShare) []AutoShareDTO {
	out := make([]AutoShareDTO, 0, len(shares))
	for _, a := range shares {
		out = append(out, AutoShareDTO{UserID: a.ShareWithID, Role: a.Role})
	}
	return out
}

// FriendshipDTO describes one row in /api/friends, oriented from the
// viewer's perspective. Direction is "outgoing" when the viewer initiated
// a pending request, "incoming" when the viewer needs to act on someone
// else's pending request, and "" (empty) for accepted friendships.
type FriendshipDTO struct {
	// FriendID is the *other* user in the pair. Omitted (zero on the wire)
	// for outgoing pending invites — those expose only the typed email so
	// the inviter never learns whether the target is a registered user.
	FriendID int64 `json:"friend_id,omitempty"`
	// Email is set only for outgoing pending invites and carries the
	// inviter-typed address. Omitted otherwise.
	Email       string     `json:"email,omitempty"`
	Status      string     `json:"status"` // "pending" | "accepted"
	Direction   string     `json:"direction,omitempty"`
	RequestedAt time.Time  `json:"requested_at"`
	AcceptedAt  *time.Time `json:"accepted_at,omitempty"`
}

// ToFriendshipDTO orients a *store.Friendship around viewerID and renders
// it for the wire. Callers must ensure viewerID is one of the pair.
func ToFriendshipDTO(f *store.Friendship, viewerID int64) FriendshipDTO {
	dto := FriendshipDTO{
		Status:      f.Status,
		RequestedAt: f.RequestedAt,
		AcceptedAt:  f.AcceptedAt,
	}
	if f.Status == "pending" {
		if f.RequestedBy == viewerID {
			dto.Direction = "outgoing"
			// No FriendID on the wire: it would let the inviter look up
			// the target in /api/users.
			dto.Email = f.InvitedEmail
			return dto
		}
		dto.Direction = "incoming"
	}
	dto.FriendID = f.FriendID(viewerID)
	return dto
}

// OutgoingInviteToFriendshipDTO renders a pending_friend_invites row as
// an outgoing-pending FriendshipDTO. Used by the list handler to union
// email-only invites (target not yet registered) with friendship rows.
func OutgoingInviteToFriendshipDTO(p *store.PendingFriendInvite) FriendshipDTO {
	return FriendshipDTO{
		Email:       p.EmailLower,
		Status:      "pending",
		Direction:   "outgoing",
		RequestedAt: p.CreatedAt,
	}
}

type UserEmailDTO struct {
	ID         int64      `json:"id"`
	Address    string     `json:"address"`
	Verified   bool       `json:"verified"`
	VerifiedAt *time.Time `json:"verified_at,omitempty"`
	CreatedAt  time.Time  `json:"created_at"`
	IsPrimary  bool       `json:"is_primary"`
}

func ToUserEmailDTO(e *store.UserEmail) UserEmailDTO {
	return UserEmailDTO{
		ID:         e.ID,
		Address:    e.Address,
		Verified:   e.Verified,
		VerifiedAt: e.VerifiedAt,
		CreatedAt:  e.CreatedAt,
		IsPrimary:  e.IsPrimary,
	}
}

type PositionDTO struct {
	Ts            time.Time `json:"ts"`
	Lat           float64   `json:"lat"`
	Lon           float64   `json:"lon"`
	AltitudeFt    *int32    `json:"altitude_ft,omitempty"`
	GroundspeedKt *int32    `json:"groundspeed_kt,omitempty"`
	HeadingDeg    *int16    `json:"heading_deg,omitempty"`
	IsEstimated   bool      `json:"is_estimated"`
}

func ToPositionDTO(p *store.Position) PositionDTO {
	return PositionDTO{
		Ts: p.Ts, Lat: p.Lat, Lon: p.Lon,
		AltitudeFt: p.AltitudeFt, GroundspeedKt: p.GroundspeedKt, HeadingDeg: p.HeadingDeg,
		IsEstimated: p.IsEstimated,
	}
}

type FlightDTO struct {
	ID           int64      `json:"id"`
	Ident        string     `json:"ident"`
	ICAO24       *string    `json:"icao24,omitempty"`
	ScheduledOut time.Time  `json:"scheduled_out"`
	ScheduledIn  time.Time  `json:"scheduled_in"`
	EstimatedOut *time.Time `json:"estimated_out,omitempty"`
	EstimatedIn  *time.Time `json:"estimated_in,omitempty"`
	ActualOut    *time.Time `json:"actual_out,omitempty"`
	ActualIn     *time.Time `json:"actual_in,omitempty"`
	OriginIATA   string     `json:"origin_iata"`
	OriginLat    *float64   `json:"origin_lat,omitempty"`
	OriginLon    *float64   `json:"origin_lon,omitempty"`
	DestIATA     string     `json:"dest_iata"`
	DestLat      *float64   `json:"dest_lat,omitempty"`
	DestLon      *float64   `json:"dest_lon,omitempty"`
	Status       string     `json:"status"`
	Notes        string     `json:"notes"`
	LastPolledAt *time.Time `json:"last_polled_at,omitempty"`
	CreatedBy    *int64     `json:"created_by,omitempty"`
	PassengerIDs []int64    `json:"passenger_ids"`
	// IsPublic flips the flight to "visible to every authenticated user".
	IsPublic bool `json:"is_public"`
	// SharedUserIDs lists explicit share-list members. Always non-nil
	// (empty slice when nobody has been explicitly shared with).
	SharedUserIDs  []int64      `json:"shared_user_ids"`
	LatestPosition *PositionDTO `json:"latest_position,omitempty"`
	// Recent positions, oldest → newest, used to draw the flown track on the
	// map. nil when there is no track yet.
	Track []PositionDTO `json:"track,omitempty"`
}

func ToFlightDTO(
	f *store.Flight,
	passengerIDs []int64,
	sharedUserIDs []int64,
	latest *store.Position,
	track []*store.Position,
) FlightDTO {
	if passengerIDs == nil {
		passengerIDs = []int64{}
	}
	if sharedUserIDs == nil {
		sharedUserIDs = []int64{}
	}
	dto := FlightDTO{
		ID:            f.ID,
		Ident:         f.Ident,
		ICAO24:        f.ICAO24,
		ScheduledOut:  f.ScheduledOut,
		ScheduledIn:   f.ScheduledIn,
		EstimatedOut:  f.EstimatedOut,
		EstimatedIn:   f.EstimatedIn,
		ActualOut:     f.ActualOut,
		ActualIn:      f.ActualIn,
		OriginIATA:    f.OriginIATA,
		OriginLat:     f.OriginLat,
		OriginLon:     f.OriginLon,
		DestIATA:      f.DestIATA,
		DestLat:       f.DestLat,
		DestLon:       f.DestLon,
		Status:        f.Status,
		Notes:         f.Notes,
		LastPolledAt:  f.LastPolledAt,
		CreatedBy:     f.CreatedBy,
		PassengerIDs:  passengerIDs,
		IsPublic:      f.IsPublic,
		SharedUserIDs: sharedUserIDs,
	}
	if latest != nil {
		p := ToPositionDTO(latest)
		dto.LatestPosition = &p
	}
	if len(track) > 0 {
		dto.Track = make([]PositionDTO, len(track))
		for i, p := range track {
			dto.Track[i] = ToPositionDTO(p)
		}
	}
	return dto
}

// NotificationsDTO is the body of GET /api/notifications and the
// payload of notifications.updated SSE events. It is intentionally an
// open-shape struct: new notification kinds get added as new fields
// with omitempty, so older clients ignoring them keep working.
type NotificationsDTO struct {
	FriendRequestsPending int `json:"friend_requests_pending"`
	UnreadAlerts          int `json:"unread_alerts"`
	UnreadShares          int `json:"unread_shares"`
	// Alert is set only on the alert.created SSE event the poller publishes
	// when a tracked flight changes meaningfully (spec §9). It is omitted on
	// the GET /api/notifications body and on friend-count updates.
	Alert *FlightAlertDTO `json:"alert,omitempty"`
}

// FlightAlertDTO is a persisted in-app flight-change alert. It is the payload
// carried on the alert.created SSE event the poller publishes when a tracked
// flight changes (spec §9). GET /api/alerts returns the generic
// NotificationItemDTO (flight alerts merged with share notifications); flight
// alerts are mapped into that shape there.
type FlightAlertDTO struct {
	ID         int64      `json:"id"`
	PlanPartID int64      `json:"plan_part_id"`
	PlanID     int64      `json:"plan_id"`
	TripID     int64      `json:"trip_id"`
	Ident      string     `json:"ident"`
	Kind       string     `json:"kind"` // delayed|cancelled|diverted|reinstated|gate|arrival_gate|gate_assigned|arrival_gate_assigned|belt|terminal
	Status     string     `json:"status"`
	Message    string     `json:"message"`
	CreatedAt  time.Time  `json:"created_at"`
	ReadAt     *time.Time `json:"read_at,omitempty"`
}

// ToFlightAlertDTO projects a stored alert onto the wire shape.
func ToFlightAlertDTO(a store.FlightAlert) FlightAlertDTO {
	return FlightAlertDTO{
		ID:         a.ID,
		PlanPartID: a.PlanPartID,
		PlanID:     a.PlanID,
		TripID:     a.TripID,
		Ident:      a.Ident,
		Kind:       a.Kind,
		Status:     a.Status,
		Message:    a.Message,
		CreatedAt:  a.CreatedAt,
		ReadAt:     a.ReadAt,
	}
}

// Inbox item sources. These tag which backing table an inbox item came from
// (flight alerts and share notifications use separate id sequences) so the
// client can target the right delete endpoint without sniffing the kind.
const (
	NotificationSourceFlight = "flight"
	NotificationSourceShare  = "notification"
)

// NotificationItemDTO is one generic inbox item, the element type of
// GET /api/alerts. Flight alerts and share notifications are both mapped
// onto this shape and merged time-sorted. PlanPartID is populated only for
// flight alerts (to deep-link to the tracker) and is nil for all other kinds.
// Source identifies the backing table for the delete endpoint.
type NotificationItemDTO struct {
	ID         int64      `json:"id"`
	Source     string     `json:"source"` // flight|notification
	Kind       string     `json:"kind"`
	ActorID    *int64     `json:"actor_id,omitempty"`
	TripID     *int64     `json:"trip_id,omitempty"`
	PlanID     *int64     `json:"plan_id,omitempty"`
	PlanPartID *int64     `json:"plan_part_id,omitempty"`
	Message    string     `json:"message"`
	CreatedAt  time.Time  `json:"created_at"`
	ReadAt     *time.Time `json:"read_at,omitempty"`
}

// ToNotificationItemDTO projects a stored notification onto the inbox shape.
func ToNotificationItemDTO(n store.Notification) NotificationItemDTO {
	return NotificationItemDTO{
		ID: n.ID, Source: NotificationSourceShare, Kind: n.Kind, ActorID: n.ActorID,
		TripID: n.TripID, PlanID: n.PlanID, Message: n.Message,
		CreatedAt: n.CreatedAt, ReadAt: n.ReadAt,
	}
}

// PoiDTO is a point of interest suggested near a location.
type PoiDTO struct {
	ID          string  `json:"id"` // "<osmType>/<osmID>", stable for React keys
	Name        string  `json:"name"`
	Category    string  `json:"category"`
	Lat         float64 `json:"lat"`
	Lon         float64 `json:"lon"`
	DistanceM   int     `json:"distance_m"`
	Address     string  `json:"address,omitempty"`
	Description string  `json:"description,omitempty"`
	Wikidata    string  `json:"wikidata,omitempty"`
	Wikipedia   string  `json:"wikipedia,omitempty"`
	Website     string  `json:"website,omitempty"`
}

// PoiResponseDTO wraps the resolved search centre and the POIs around it.
type PoiResponseDTO struct {
	Center      CoordsDTO `json:"center"`
	CenterLabel string    `json:"center_label,omitempty"`
	Pois        []PoiDTO  `json:"pois"`
}

// =====================================================================
// Trip-planning DTOs (LOCKED CONTRACT — shared verbatim with the frontend
// agent). Field names/types must not drift; see the Wave 0a contract in
// docs/plan/2026-05-29-trip-planning-implementation-plan.md §4.
// =====================================================================

// TripDTO is one trip with the viewer's role, members, and tags. Dates are
// "YYYY-MM-DD" strings (nullable); the effective span is derived client-side
// from the plans' parts when these are null.
type TripDTO struct {
	ID          int64  `json:"id"`
	Name        string `json:"name"`
	Destination string `json:"destination"`
	// Description is free-form, markdown-enabled trip notes (issue #112).
	Description string  `json:"description"`
	StartsOn    *string `json:"starts_on,omitempty"` // YYYY-MM-DD
	EndsOn      *string `json:"ends_on,omitempty"`
	// Inferred from the trip's parts when StartsOn/EndsOn aren't set (list only).
	EffectiveStart *string `json:"effective_start,omitempty"` // YYYY-MM-DD
	EffectiveEnd   *string `json:"effective_end,omitempty"`
	// SpanStart/SpanEnd are the instants the trip runs between, in its first
	// and last items' zones, for Upcoming / Now / Past.
	SpanStart *time.Time `json:"span_start,omitempty"`
	SpanEnd   *time.Time `json:"span_end,omitempty"`
	CreatedBy *int64     `json:"created_by,omitempty"`
	MyRole    string     `json:"my_role"` // owner|editor|viewer
	// ViewerIsPassenger is true when the viewer is a passenger on at least one
	// plan in the trip (i.e. they're travelling on it), as opposed to merely
	// having the trip shared with them. The trip list uses it to file
	// passenger trips under "My trips" and badge them (issue #19).
	ViewerIsPassenger bool            `json:"viewer_is_passenger"`
	Members           []TripMemberDTO `json:"members"`
	// PassengerIDs are the user ids added as trip-level passengers — travellers
	// on the whole trip, distinct from members merely shared the trip (#20).
	PassengerIDs []int64  `json:"passenger_ids"`
	Tags         []string `json:"tags"`
	// CountryCode is the trip's main country (lowercase ISO 3166-1 alpha-2),
	// derived by geocoding the destination, for the trip-card flag. Omitted
	// while underived; "zz" means derived-but-unknown (FE shows no flag).
	CountryCode string    `json:"country_code,omitempty"`
	CreatedAt   time.Time `json:"created_at"`
	UpdatedAt   time.Time `json:"updated_at"`
	// ReminderOptedIn / ReminderLeadHours are the requesting viewer's trip-level
	// upcoming-plan reminder opt-in (issue #11), projected per-viewer.
	ReminderOptedIn   bool `json:"reminder_opted_in"`
	ReminderLeadHours int  `json:"reminder_lead_hours"`
	// NoCheckedBags is the requesting viewer's "no checked bags on this trip"
	// flag (issue #180): when set, baggage belt alerts are not sent to them.
	NoCheckedBags bool `json:"no_checked_bags"`
	// ShareAllFriendsRole is the persistent "share with all friends" role
	// ("viewer"|"editor") granted to every accepted friend; omitted when off.
	ShareAllFriendsRole string `json:"share_all_friends_role,omitempty"`
}

// TripMemberDTO is one membership edge.
type TripMemberDTO struct {
	UserID int64  `json:"user_id"`
	Role   string `json:"role"` // owner|editor|viewer
}

// PlanDTO is a booking with its parts and per-plan visibility. passenger_ids
// is always non-nil.
type PlanDTO struct {
	ID              int64    `json:"id"`
	TripID          int64    `json:"trip_id"`
	Type            string   `json:"type"`
	Title           string   `json:"title"`
	ConfirmationRef string   `json:"confirmation_ref"`
	TicketNumber    string   `json:"ticket_number"`
	Notes           string   `json:"notes"`
	Source          string   `json:"source"`
	CostAmount      *float64 `json:"cost_amount,omitempty"`
	CostCurrency    string   `json:"cost_currency"`
	// Supplier contact block: who the booking is with and how to reach them.
	// Consistent across every plan type (issue: plan contact info).
	SupplierName string            `json:"supplier_name"`
	ContactEmail string            `json:"contact_email"`
	ContactPhone string            `json:"contact_phone"`
	Website      string            `json:"website"`
	CreatedBy    *int64            `json:"created_by,omitempty"`
	PassengerIDs []int64           `json:"passenger_ids"`
	Visibility   PlanVisibilityDTO `json:"visibility"`
	// AlertOptedIn is whether the requesting viewer has opted in to this plan's
	// change alerts (a plan_alert_optin row). Computed per-viewer at assembly.
	AlertOptedIn bool `json:"alert_opted_in"`
	// ReminderOverride is the viewer's per-plan reminder override (issue #11):
	// "inherit" (use the trip setting), "on", or "off". ReminderLeadHours is the
	// override's lead in hours when "on" (else the default 24).
	ReminderOverride  string `json:"reminder_override"`
	ReminderLeadHours int    `json:"reminder_lead_hours"`
	// ShareAllFriends grants every accepted friend of the trip view access to
	// this plan when true (per-plan all-friends share).
	ShareAllFriends bool          `json:"share_all_friends"`
	Parts           []PlanPartDTO `json:"parts"`
	// Attachments are the plan's uploaded files (issue #91). Always non-nil
	// (empty when the feature is off or the plan has none).
	Attachments []AttachmentDTO `json:"attachments"`
	// Links are the plan's title/URL pairs (issue #109). Always non-nil, and
	// empty for a viewer who can't see booking details.
	Links     []PlanLinkDTO `json:"links"`
	CreatedAt time.Time     `json:"created_at"`
	UpdatedAt time.Time     `json:"updated_at"`
}

// PlanLinkDTO is one title/URL pair on a plan (issue #109).
type PlanLinkDTO struct {
	ID    int64  `json:"id"`
	Title string `json:"title"`
	URL   string `json:"url"`
}

// ToPlanLinkDTO projects a stored link into its DTO.
func ToPlanLinkDTO(l *store.PlanLink) PlanLinkDTO {
	return PlanLinkDTO{ID: l.ID, Title: l.Title, URL: l.URL}
}

// AttachmentDTO is one uploaded file on a plan. The bytes are fetched from the
// download endpoint (/api/attachments/{id}); only metadata travels in JSON.
type AttachmentDTO struct {
	ID          int64     `json:"id"`
	PlanID      int64     `json:"plan_id"`
	Filename    string    `json:"filename"`
	ContentType string    `json:"content_type"`
	SizeBytes   int64     `json:"size_bytes"`
	UploadedBy  *int64    `json:"uploaded_by,omitempty"`
	CreatedAt   time.Time `json:"created_at"`
}

// ToAttachmentDTO projects a stored attachment into its DTO. The storage key is
// deliberately omitted — it's an internal handle, never exposed to clients.
func ToAttachmentDTO(a *store.PlanAttachment) AttachmentDTO {
	return AttachmentDTO{
		ID:          a.ID,
		PlanID:      a.PlanID,
		Filename:    a.Filename,
		ContentType: a.ContentType,
		SizeBytes:   a.SizeBytes,
		UploadedBy:  a.UploadedBy,
		CreatedAt:   a.CreatedAt,
	}
}

// TripFeedDTO is one registered iCal feed on a trip. The cached events are
// fetched separately (ExternalEventDTO); this carries just the source URL and
// its health, for the Edit trip dialog.
type TripFeedDTO struct {
	ID            int64      `json:"id"`
	TripID        int64      `json:"trip_id"`
	URL           string     `json:"url"`
	Name          string     `json:"name"`
	Timezone      string     `json:"timezone"`
	LastFetchedAt *time.Time `json:"last_fetched_at,omitempty"`
	LastError     string     `json:"last_error,omitempty"`
}

// ToTripFeedDTO projects a stored feed into its DTO.
func ToTripFeedDTO(f *store.TripFeed) TripFeedDTO {
	return TripFeedDTO{
		ID:            f.ID,
		TripID:        f.TripID,
		URL:           f.URL,
		Name:          f.Name,
		Timezone:      f.Timezone,
		LastFetchedAt: f.LastFetchedAt,
		LastError:     f.LastError,
	}
}

// ExternalEventDTO is one read-only event pulled from a trip's iCal feed. It is
// deliberately separate from PlanDTO: external events never join the plan model
// (no split/link/sharing/map/.ics-export), they only render as their own tiles.
type ExternalEventDTO struct {
	ID          int64      `json:"id"`
	FeedID      int64      `json:"feed_id"`
	FeedName    string     `json:"feed_name,omitempty"`
	Title       string     `json:"title"`
	Location    string     `json:"location,omitempty"`
	Description string     `json:"description,omitempty"`
	StartsAt    time.Time  `json:"starts_at"`
	EndsAt      *time.Time `json:"ends_at,omitempty"`
	StartTZ     string     `json:"start_tz,omitempty"`
	// StartTZSource is confirmed, inferred or unknown.
	StartTZSource string `json:"start_tz_source"`
	AllDay        bool   `json:"all_day"`
}

// ToExternalEventDTO projects a cached feed event into its DTO.
func ToExternalEventDTO(e *store.TripFeedEvent) ExternalEventDTO {
	return ExternalEventDTO{
		ID:            e.ID,
		FeedID:        e.FeedID,
		FeedName:      e.FeedName,
		Title:         e.Summary,
		Location:      e.Location,
		Description:   e.Description,
		StartsAt:      e.StartsAt,
		EndsAt:        e.EndsAt,
		StartTZ:       e.StartTZ,
		StartTZSource: e.StartTZSource,
		AllDay:        e.AllDay,
	}
}

// ProposedPlanDTO is a plan the ingest pipeline proposes, awaiting
// confirmation (matches the FE ProposedPlan). Confidence is 0..1;
// SupersedesPartID is set when the proposal would supersede an existing part
// (a rebooking).
type ProposedPlanDTO struct {
	Type             string        `json:"type"`
	Title            string        `json:"title"`
	ConfirmationRef  string        `json:"confirmation_ref"`
	TicketNumber     string        `json:"ticket_number"`
	Notes            string        `json:"notes"`
	CostAmount       *float64      `json:"cost_amount,omitempty"`
	CostCurrency     string        `json:"cost_currency"`
	SupplierName     string        `json:"supplier_name"`
	ContactEmail     string        `json:"contact_email"`
	ContactPhone     string        `json:"contact_phone"`
	Website          string        `json:"website"`
	Confidence       float64       `json:"confidence"`
	Parts            []PlanPartDTO `json:"parts"`
	SupersedesPartID *int64        `json:"supersedes_part_id,omitempty"`
}

// IngestResultDTO is the response of the propose endpoint (matches the FE
// IngestResult). Proposals is always non-nil.
type IngestResultDTO struct {
	Proposals []ProposedPlanDTO `json:"proposals"`
}

// ImportResultDTO is the response from importing a whole .ics. A TripIt export
// yields one trip; a Kayak feed yields several, so Trips lists them all (created
// or reused) and Trip is the first for single-trip callers. Added/Skipped are
// the totals across every trip: plans added vs skipped as already-imported.
type ImportResultDTO struct {
	Trip    TripDTO   `json:"trip"`
	Trips   []TripDTO `json:"trips"`
	Added   int       `json:"added"`
	Skipped int       `json:"skipped"`
}

// PlanVisibilityDTO carries the per-plan privacy mode and named users.
// mode is "everyone" when no override row exists; user_ids is always non-nil.
type PlanVisibilityDTO struct {
	Mode    string  `json:"mode"` // everyone|hidden_from|only_visible_to
	UserIDs []int64 `json:"user_ids"`
}

// PlanPartDTO is one timeline entry. Exactly one of the typed detail pointers
// is populated, selected by Type. effective_at is the part's effective start
// (the flight's effective departure, else StartsAt) so the front end sorts
// every type uniformly.
type PlanPartDTO struct {
	ID            int64      `json:"id"`
	PlanID        int64      `json:"plan_id"`
	Type          string     `json:"type"`
	Seq           int        `json:"seq"`
	StartsAt      time.Time  `json:"starts_at"`
	EndsAt        *time.Time `json:"ends_at,omitempty"`
	StartTZ       string     `json:"start_tz"`
	EndTZ         string     `json:"end_tz"`
	StartTZSource string     `json:"start_tz_source"`
	EndTZSource   string     `json:"end_tz_source"`
	StartLabel    string     `json:"start_label"`
	StartLat      *float64   `json:"start_lat,omitempty"`
	StartLon      *float64   `json:"start_lon,omitempty"`
	StartAddress  string     `json:"start_address"`
	EndLabel      string     `json:"end_label"`
	EndLat        *float64   `json:"end_lat,omitempty"`
	EndLon        *float64   `json:"end_lon,omitempty"`
	EndAddress    string     `json:"end_address"`
	Status        string     `json:"status"`
	EffectiveAt   time.Time  `json:"effective_at"`
	// Start and End are the effective time blocks for each end of the part;
	// End is nil when the part has no end time.
	Start        TimeBlockDTO          `json:"start"`
	End          *TimeBlockDTO         `json:"end,omitempty"`
	SupersedesID *int64                `json:"supersedes_id,omitempty"`
	DismissedAt  *time.Time            `json:"dismissed_at,omitempty"`
	Flight       *FlightDetailDTO      `json:"flight,omitempty"`
	Hotel        *HotelDetailDTO       `json:"hotel,omitempty"`
	Train        *TrainDetailDTO       `json:"train,omitempty"`
	Ground       *GroundDetailDTO      `json:"ground,omitempty"`
	Dining       *DiningDetailDTO      `json:"dining,omitempty"`
	Excursion    *ExcursionDetailDTO   `json:"excursion,omitempty"`
	IceCream     *IceCreamDetailDTO    `json:"ice_cream,omitempty"`
	Meeting      *MeetingDetailDTO     `json:"meeting,omitempty"`
	Event        *EventDetailDTO       `json:"event,omitempty"`
	VehicleHire  *VehicleHireDetailDTO `json:"vehicle_hire,omitempty"`
	// Title is the owning plan's title (the user-facing name of the booking,
	// e.g. an ice cream parlour's name), copied onto the part so the map marker
	// and list can show it. '' when unknown (e.g. ingest preview parts).
	Title string `json:"title,omitempty"`
	// Who added the plan + who's on it, so the map can show whose plan it is.
	// Populated for the tracker and trip-detail payloads.
	Owner      *UserDTO  `json:"owner,omitempty"`
	Passengers []UserDTO `json:"passengers,omitempty"`
	// SupplierName is who the booking is with (airline, operator…), copied from
	// the part's plan so the map row can show it. '' when unknown.
	SupplierName string `json:"supplier_name,omitempty"`
	// TripOwnerID is the user id of the owner of the containing trip. The map
	// hashes it to a per-person colour so each person's trips share a hue
	// (issue #13). 0 when unknown (e.g. ingest preview parts).
	TripOwnerID int64 `json:"trip_owner_id,omitempty"`
	// Coords pinned by the user — a manual override the geocoder leaves alone.
	// Drives the edit dialog's pinned state. Omitted (false) when geocoded.
	StartCoordsPinned bool `json:"start_coords_pinned,omitempty"`
	EndCoordsPinned   bool `json:"end_coords_pinned,omitempty"`
}

// FlightDetailDTO is the flight-type satellite payload, including tracker
// positions.
type FlightDetailDTO struct {
	Ident           string     `json:"ident"`
	ICAO24          *string    `json:"icao24,omitempty"`
	Callsign        string     `json:"callsign"`
	ScheduledOut    time.Time  `json:"scheduled_out"`
	ScheduledIn     time.Time  `json:"scheduled_in"`
	EstimatedOut    *time.Time `json:"estimated_out,omitempty"`
	EstimatedIn     *time.Time `json:"estimated_in,omitempty"`
	ActualOut       *time.Time `json:"actual_out,omitempty"`
	ActualIn        *time.Time `json:"actual_in,omitempty"`
	OriginIATA      string     `json:"origin_iata"`
	DestIATA        string     `json:"dest_iata"`
	FlightStatus    string     `json:"flight_status"`
	OriginGate      string     `json:"origin_gate"`
	DestGate        string     `json:"dest_gate"`
	OriginTerminal  string     `json:"origin_terminal"`
	DestTerminal    string     `json:"dest_terminal"`
	AircraftType    string     `json:"aircraft_type"`
	DestBaggageBelt string     `json:"dest_baggage_belt"`
	// Departure and Arrival are the effective time blocks; Arrival is nil when
	// the flight has no arrival time.
	Departure TimeBlockDTO  `json:"departure"`
	Arrival   *TimeBlockDTO `json:"arrival,omitempty"`
	// Resolved is true when the route came from the flight-data provider. The
	// client makes the origin/dest IATA editable only when this is false (a
	// manually-entered flight the provider can't track), so a manual route is
	// never clobbered by a re-resolve.
	Resolved       bool          `json:"resolved"`
	LastPolledAt   *time.Time    `json:"last_polled_at,omitempty"`
	LatestPosition *PositionDTO  `json:"latest_position,omitempty"`
	Track          []PositionDTO `json:"track,omitempty"`
}

// HotelDetailDTO is the hotel-type satellite payload. standard_checkin/out are
// "HH:MM" local; checkin_suggested/checkout_suggested are the derived smart
// times (§10), nil when not computed.
type HotelDetailDTO struct {
	PropertyName      string     `json:"property_name"`
	Address           string     `json:"address"`
	Phone             string     `json:"phone"`
	RoomType          string     `json:"room_type"`
	Kind              string     `json:"kind"`
	Guests            *int       `json:"guests,omitempty"`
	StandardCheckin   *string    `json:"standard_checkin,omitempty"` // HH:MM
	StandardCheckout  *string    `json:"standard_checkout,omitempty"`
	CheckinSuggested  *time.Time `json:"checkin_suggested,omitempty"`
	CheckoutSuggested *time.Time `json:"checkout_suggested,omitempty"`
}

// TrainDetailDTO is the train-type satellite payload.
type TrainDetailDTO struct {
	Operator  string `json:"operator"`
	ServiceNo string `json:"service_no"`
	Coach     string `json:"coach"`
	Seat      string `json:"seat"`
	Class     string `json:"class"`
	Platform  string `json:"platform"`
}

// GroundDetailDTO is the ground-transport satellite payload.
type GroundDetailDTO struct {
	Provider string `json:"provider"`
	Phone    string `json:"phone"`
	Vehicle  string `json:"vehicle"`
	Driver   string `json:"driver"`
	Pax      *int   `json:"pax,omitempty"`
}

// DiningDetailDTO is the dining-reservation satellite payload.
type DiningDetailDTO struct {
	PartySize       *int   `json:"party_size,omitempty"`
	ReservationName string `json:"reservation_name"`
	Phone           string `json:"phone"`
}

// ExcursionDetailDTO is the excursion/activity satellite payload.
type ExcursionDetailDTO struct {
	Provider    string `json:"provider"`
	TicketCount *int   `json:"ticket_count,omitempty"`
}

// IceCreamDetailDTO is the ice-cream-stop satellite payload: a 0–5 star rating
// and a free-text note of what was ordered.
type IceCreamDetailDTO struct {
	Rating      int    `json:"rating"`
	WhatOrdered string `json:"what_ordered"`
}

// MeetingDetailDTO is the meeting satellite payload (stand-ups, org sessions).
type MeetingDetailDTO struct {
	Location  string `json:"location"`
	Organiser string `json:"organiser"`
	Platform  string `json:"platform"`
}

// EventDetailDTO is the event satellite payload: any ticketed or attended
// happening — talks, concerts, cinema, theatre, sports, etc.
type EventDetailDTO struct {
	Performer string `json:"performer"`
	Category  string `json:"category"`
	VenueArea string `json:"venue_area"`
	URL       string `json:"url"`
}

// VehicleHireDetailDTO is the vehicle-hire satellite payload. ExcessAmount and
// DepositAmount stay pointers on the wire, mirroring store.VehicleHireDetail,
// so "not stated" (nil) stays distinct from a genuine zero excess/deposit.
type VehicleHireDetailDTO struct {
	Category        string   `json:"category"`
	Vehicle         string   `json:"vehicle"`
	Transmission    string   `json:"transmission"`
	FuelPolicy      string   `json:"fuel_policy"`
	Mileage         string   `json:"mileage"`
	ExcessAmount    *float64 `json:"excess_amount,omitempty"`
	ExcessCurrency  string   `json:"excess_currency,omitempty"`
	DepositAmount   *float64 `json:"deposit_amount,omitempty"`
	DepositCurrency string   `json:"deposit_currency,omitempty"`
}

// TrackerPartDTO is the convergence-view payload: a labelled trackable part
// with its latest position, flattened across plans/trips.
type TrackerPartDTO struct {
	PlanPartID     int64        `json:"plan_part_id"`
	PlanID         int64        `json:"plan_id"`
	TripID         int64        `json:"trip_id"`
	OwnerID        *int64       `json:"owner_id,omitempty"`
	Title          string       `json:"title"`
	Status         string       `json:"status"`
	EffectiveAt    time.Time    `json:"effective_at"`
	Ident          string       `json:"ident"`
	DestIATA       string       `json:"dest_iata"`
	LatestPosition *PositionDTO `json:"latest_position,omitempty"`
	// LastPolledAt and Track let the live SSE merge keep the flight card's
	// "Last polled" freshness and the flown-track polyline current — without
	// them the FE freezes both at the last full HTTP fetch, so a moving plane
	// trails no path and "Last polled" drifts stale (issue: flight-path-polling).
	LastPolledAt *time.Time    `json:"last_polled_at,omitempty"`
	Track        []PositionDTO `json:"track,omitempty"`
}

// TrackerMarkerDTO is one geocoded non-flight place plotted on the tracker map
// (a hotel, a taxi pickup/dropoff, a dining spot…) — one per coordinate.
type TrackerMarkerDTO struct {
	PlanPartID int64   `json:"plan_part_id"`
	TripID     int64   `json:"trip_id"`
	Type       string  `json:"type"`
	Label      string  `json:"label"`
	Lat        float64 `json:"lat"`
	Lon        float64 `json:"lon"`
	// Instant (RFC3339) + tz of this endpoint, so the map tooltip shows a
	// local time. Null when the endpoint has no meaningful time.
	When *string `json:"when,omitempty"`
	Tz   string  `json:"tz,omitempty"`
}

// TrackerResponseDTO is the unified map+list payload: every mappable, visible
// part in the window (any type), as full PlanPartDTOs so the map can draw paths
// + pins and the list can expand to flight/venue detail (PRD §6.5/§11). Flight
// parts carry their latest position + flown track.
type TrackerResponseDTO struct {
	Parts []PlanPartDTO `json:"parts"`
}

// TagSuggestionDTO is one autocomplete entry for GET /api/tags/suggest.
type TagSuggestionDTO struct {
	Label string `json:"label"`
}

// ToTripDTO renders a trip with the viewer's role, members, and tags. The
// caller supplies myRole, members, and tags (already gathered) so the DTO
// stays a pure projection. Wave 1A wires the gathering in handlers_trips.go.
func ToTripDTO(t *store.Trip, myRole string, members []TripMemberDTO, tags []string) TripDTO {
	if members == nil {
		members = []TripMemberDTO{}
	}
	if tags == nil {
		tags = []string{}
	}
	dto := TripDTO{
		ID:                  t.ID,
		Name:                t.Name,
		Destination:         t.Destination,
		Description:         t.Description,
		CreatedBy:           t.CreatedBy,
		MyRole:              myRole,
		Members:             members,
		Tags:                tags,
		CountryCode:         t.CountryCode,
		CreatedAt:           t.CreatedAt,
		UpdatedAt:           t.UpdatedAt,
		ShareAllFriendsRole: t.ShareAllFriendsRole,
	}
	if t.StartsOn != nil {
		s := t.StartsOn.Format("2006-01-02")
		dto.StartsOn = &s
	}
	if t.EndsOn != nil {
		s := t.EndsOn.Format("2006-01-02")
		dto.EndsOn = &s
	}
	if t.EffectiveStart != nil {
		day, _ := tripEdgeDate(*t.EffectiveStart, t.FirstTZ, t.FirstTZSource)
		s := day.Format("2006-01-02")
		dto.EffectiveStart = &s
	}
	if t.EffectiveEnd != nil {
		day, _ := tripEdgeDate(*t.EffectiveEnd, t.LastTZ, t.LastTZSource)
		s := day.Format("2006-01-02")
		dto.EffectiveEnd = &s
	}
	dto.SpanStart, dto.SpanEnd = tripSpanEdges(t)
	return dto
}

// ToTripMemberDTO projects a membership row.
func ToTripMemberDTO(m *store.TripMember) TripMemberDTO {
	return TripMemberDTO{UserID: m.UserID, Role: m.Role}
}

// providerZone is the zone a flight end's blocks are built with. A floating
// end stores no zone, yet a provider estimate or actual on it is a true
// instant, so it is quoted at the end's own airport (timing.AirportZone) and
// newTimeBlock marks it confirmed, or unknown when the airport cannot be
// placed. newTimeBlock keeps that zone off the end's scheduled and derived
// times, which are wall-clock digits and stay floating. Any other end uses
// the zone it stored.
func providerZone(tz, src, iata string, lat, lon *float64) string {
	if tz != "" || src != string(timing.Floating) {
		return tz
	}
	zone, _ := timing.AirportZone(iata, lat, lon)
	return zone
}

// ToPlanPartDTO renders a part with its type-specific detail. The detail is
// passed in (already loaded by the store) as exactly one non-nil pointer. A
// flight's ends carry the zone and source as stored: there is no read-time
// airport fallback, since the startup pass (BackfillPartTimezones) writes an
// unknown flight end's airport zone as confirmed. The one airport lookup left
// is providerZone's, for a floating end's provider times.
//
// effective_at: for flight parts it is the effective departure from the timing
// package; for every other type it is StartsAt.
func ToPlanPartDTO(
	p *store.PlanPart,
	flight *store.FlightDetail,
	hotel *store.HotelDetail,
	train *store.TrainDetail,
	ground *store.GroundDetail,
	dining *store.DiningDetail,
	excursion *store.ExcursionDetail,
	iceCream *store.IceCreamDetail,
	meeting *store.MeetingDetail,
	event *store.EventDetail,
	vehicleHire *store.VehicleHireDetail,
	latest *store.Position,
	track []*store.Position,
) PlanPartDTO {
	startTZ, endTZ := p.StartTZ, p.EndTZ
	startSrc, endSrc := p.StartTZSource, p.EndTZSource
	dto := PlanPartDTO{
		ID:                p.ID,
		PlanID:            p.PlanID,
		Type:              p.Type,
		Seq:               p.Seq,
		StartsAt:          p.StartsAt,
		EndsAt:            p.EndsAt,
		StartLabel:        p.StartLabel,
		StartLat:          p.StartLat,
		StartLon:          p.StartLon,
		StartAddress:      p.StartAddress,
		EndLabel:          p.EndLabel,
		EndLat:            p.EndLat,
		EndLon:            p.EndLon,
		EndAddress:        p.EndAddress,
		Status:            p.Status,
		EffectiveAt:       p.EffectiveAt(),
		SupersedesID:      p.SupersedesID,
		DismissedAt:       p.DismissedAt,
		StartCoordsPinned: p.StartCoordsPinned,
		EndCoordsPinned:   p.EndCoordsPinned,
	}
	switch {
	case flight != nil:
		dto.Flight = ToFlightDetailDTO(flight, latest, track,
			providerZone(startTZ, startSrc, flight.OriginIATA, p.StartLat, p.StartLon), startSrc,
			providerZone(endTZ, endSrc, flight.DestIATA, p.EndLat, p.EndLon), endSrc)
		dto.EffectiveAt = dto.Flight.Departure.At
		dto.Start = dto.Flight.Departure
		if dto.Flight.Arrival != nil {
			arr := *dto.Flight.Arrival
			dto.End = &arr
		}
	case hotel != nil:
		dto.Hotel = ToHotelDetailDTO(hotel)
	case train != nil:
		dto.Train = ToTrainDetailDTO(train)
	case ground != nil:
		dto.Ground = ToGroundDetailDTO(ground)
	case dining != nil:
		dto.Dining = ToDiningDetailDTO(dining)
	case excursion != nil:
		dto.Excursion = ToExcursionDetailDTO(excursion)
	case iceCream != nil:
		dto.IceCream = ToIceCreamDetailDTO(iceCream)
	case meeting != nil:
		dto.Meeting = ToMeetingDetailDTO(meeting)
	case event != nil:
		dto.Event = ToEventDetailDTO(event)
	case vehicleHire != nil:
		dto.VehicleHire = ToVehicleHireDetailDTO(vehicleHire)
	}
	dto.StartTZ = startTZ
	dto.EndTZ = endTZ
	dto.StartTZSource = startSrc
	dto.EndTZSource = endSrc
	if flight == nil {
		dto.Start = newTimeBlock(timing.End{At: p.StartsAt, Kind: timing.Scheduled}, startTZ, startSrc, "")
		if p.EndsAt != nil {
			end := newTimeBlock(timing.End{At: *p.EndsAt, Kind: timing.Scheduled}, endTZ, endSrc, "")
			dto.End = &end
		}
	}
	return dto
}

// ToFlightDetailDTO mirrors the old ToFlightDTO position handling and adds the
// per-end time blocks, quoted in the zones the caller supplies.
func ToFlightDetailDTO(d *store.FlightDetail, latest *store.Position, track []*store.Position, originTZ, originSrc, destTZ, destSrc string) *FlightDetailDTO {
	ft := d.Times()
	// A floating departure is not measured against provider times; the part's
	// stored source is the departure's, not the airport fallback's.
	ft.StartSource = timing.Source(originSrc)
	t := timing.Effective(ft)
	callsign := ""
	if d.Callsign != nil {
		callsign = *d.Callsign
	}
	out := &FlightDetailDTO{
		Ident:           d.Ident,
		ICAO24:          d.ICAO24,
		Callsign:        callsign,
		ScheduledOut:    d.ScheduledOut,
		ScheduledIn:     d.ScheduledIn,
		EstimatedOut:    d.EstimatedOut,
		EstimatedIn:     d.EstimatedIn,
		ActualOut:       d.ActualOut,
		ActualIn:        d.ActualIn,
		OriginIATA:      d.OriginIATA,
		DestIATA:        d.DestIATA,
		FlightStatus:    d.FlightStatus,
		OriginGate:      d.OriginGate,
		DestGate:        d.DestGate,
		OriginTerminal:  d.OriginTerminal,
		DestTerminal:    d.DestTerminal,
		AircraftType:    d.AircraftType,
		DestBaggageBelt: d.DestBaggageBelt,
		Resolved:        d.Resolved,
		LastPolledAt:    d.LastPolledAt,
		Departure:       newTimeBlock(t.Departure, originTZ, originSrc, d.OriginIATA),
	}
	if t.Arrival != nil {
		arr := newTimeBlock(*t.Arrival, destTZ, destSrc, d.DestIATA)
		out.Arrival = &arr
	}
	if latest != nil {
		pp := ToPositionDTO(latest)
		out.LatestPosition = &pp
	}
	if len(track) > 0 {
		out.Track = make([]PositionDTO, len(track))
		for i, p := range track {
			out.Track[i] = ToPositionDTO(p)
		}
	}
	return out
}

// ToHotelDetailDTO projects a hotel satellite. Suggested smart times are left
// nil here; Wave 1E computes and sets them at assembly time.
func ToHotelDetailDTO(d *store.HotelDetail) *HotelDetailDTO {
	return &HotelDetailDTO{
		PropertyName:     d.PropertyName,
		Address:          d.Address,
		Phone:            d.Phone,
		RoomType:         d.RoomType,
		Kind:             d.Kind,
		Guests:           d.Guests,
		StandardCheckin:  d.StandardCheckin,
		StandardCheckout: d.StandardCheckout,
	}
}

// ToTrainDetailDTO projects a train satellite.
func ToTrainDetailDTO(d *store.TrainDetail) *TrainDetailDTO {
	return &TrainDetailDTO{
		Operator:  d.Operator,
		ServiceNo: d.ServiceNo,
		Coach:     d.Coach,
		Seat:      d.Seat,
		Class:     d.Class,
		Platform:  d.Platform,
	}
}

// ToGroundDetailDTO projects a ground satellite.
func ToGroundDetailDTO(d *store.GroundDetail) *GroundDetailDTO {
	return &GroundDetailDTO{
		Provider: d.Provider,
		Phone:    d.Phone,
		Vehicle:  d.Vehicle,
		Driver:   d.Driver,
		Pax:      d.Pax,
	}
}

// ToDiningDetailDTO projects a dining satellite.
func ToDiningDetailDTO(d *store.DiningDetail) *DiningDetailDTO {
	return &DiningDetailDTO{
		PartySize:       d.PartySize,
		ReservationName: d.ReservationName,
		Phone:           d.Phone,
	}
}

// ToIceCreamDetailDTO projects an ice-cream satellite.
func ToIceCreamDetailDTO(d *store.IceCreamDetail) *IceCreamDetailDTO {
	return &IceCreamDetailDTO{
		Rating:      d.Rating,
		WhatOrdered: d.WhatOrdered,
	}
}

// ToExcursionDetailDTO projects an excursion satellite.
func ToExcursionDetailDTO(d *store.ExcursionDetail) *ExcursionDetailDTO {
	return &ExcursionDetailDTO{
		Provider:    d.Provider,
		TicketCount: d.TicketCount,
	}
}

// ToMeetingDetailDTO projects a meeting satellite.
func ToMeetingDetailDTO(d *store.MeetingDetail) *MeetingDetailDTO {
	return &MeetingDetailDTO{
		Location:  d.Location,
		Organiser: d.Organiser,
		Platform:  d.Platform,
	}
}

// ToEventDetailDTO projects an event satellite.
func ToEventDetailDTO(d *store.EventDetail) *EventDetailDTO {
	return &EventDetailDTO{
		Performer: d.Performer,
		Category:  d.Category,
		VenueArea: d.VenueArea,
		URL:       d.URL,
	}
}

// ToVehicleHireDetailDTO projects a vehicle-hire satellite. ExcessAmount and
// DepositAmount are passed through as-is (still *float64) so a nil stays nil
// on the wire rather than collapsing to a genuine zero.
func ToVehicleHireDetailDTO(d *store.VehicleHireDetail) *VehicleHireDetailDTO {
	return &VehicleHireDetailDTO{
		Category:        d.Category,
		Vehicle:         d.Vehicle,
		Transmission:    d.Transmission,
		FuelPolicy:      d.FuelPolicy,
		Mileage:         d.Mileage,
		ExcessAmount:    d.ExcessAmount,
		ExcessCurrency:  d.ExcessCurrency,
		DepositAmount:   d.DepositAmount,
		DepositCurrency: d.DepositCurrency,
	}
}

// CalendarTokenDTO is the wire shape for one iCal feed token. Tokens are keyed
// per (scope, resource_id): the "me" and "friends" feeds have resource_id 0,
// while each trip/plan feed carries its own resource id and is independently
// revocable, so regenerating one trip's link no longer disturbs the others.
// The URL is the ready-to-use feed link (the caller derives it from the public
// base URL since the store layer is URL-unaware).
type CalendarTokenDTO struct {
	Scope      string `json:"scope"`
	ResourceID int64  `json:"resource_id"`
	Token      string `json:"token"`
	URL        string `json:"url"`
	CreatedAt  string `json:"created_at"`
}

// ToCalendarTokenDTO projects a store token plus its precomputed feed URL onto
// the wire shape.
func ToCalendarTokenDTO(t *store.CalendarToken, url string) CalendarTokenDTO {
	return CalendarTokenDTO{
		Scope:      t.Scope,
		ResourceID: t.ResourceID,
		Token:      t.Token,
		URL:        url,
		CreatedAt:  t.CreatedAt.UTC().Format("2006-01-02T15:04:05Z07:00"),
	}
}
