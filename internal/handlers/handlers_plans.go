package handlers

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/dpage/aerly/internal/airports"
	"github.com/dpage/aerly/internal/api"
	"github.com/dpage/aerly/internal/auth"
	"github.com/dpage/aerly/internal/flightcoord"
	"github.com/dpage/aerly/internal/flightident"
	"github.com/dpage/aerly/internal/planops"
	"github.com/dpage/aerly/internal/store"
	"github.com/dpage/aerly/internal/timing"
)

// Wave 1B: plans, parts, passengers, visibility, and move.

type planPartReq struct {
	Type          string     `json:"type"`
	Seq           int        `json:"seq"`
	StartsAt      time.Time  `json:"starts_at"`
	EndsAt        *time.Time `json:"ends_at"`
	StartTZ       string     `json:"start_tz"`
	EndTZ         string     `json:"end_tz"`
	StartTZSource string     `json:"start_tz_source,omitempty"`
	EndTZSource   string     `json:"end_tz_source,omitempty"`
	// StartLocal/EndLocal are wall-clock times, "YYYY-MM-DDTHH:MM", at
	// StartTZ/EndTZ; the server converts them (see local_times.go). Send
	// either these or StartsAt/EndsAt, not both.
	StartLocal   string   `json:"start_local,omitempty"`
	EndLocal     string   `json:"end_local,omitempty"`
	StartLabel   string   `json:"start_label"`
	StartLat     *float64 `json:"start_lat"`
	StartLon     *float64 `json:"start_lon"`
	StartAddress string   `json:"start_address"`
	EndLabel     string   `json:"end_label"`
	EndLat       *float64 `json:"end_lat"`
	EndLon       *float64 `json:"end_lon"`
	EndAddress   string   `json:"end_address"`
	// StartCoordsPinned/EndCoordsPinned: send true alongside start_lat/start_lon
	// (or end_lat/end_lon) to pin the coordinates against the async geocoder.
	StartCoordsPinned bool   `json:"start_coords_pinned,omitempty"`
	EndCoordsPinned   bool   `json:"end_coords_pinned,omitempty"`
	Status            string `json:"status"`

	Flight    *flightDetailReq    `json:"flight"`
	Hotel     *hotelDetailReq     `json:"hotel"`
	Train     *trainDetailReq     `json:"train"`
	Ground    *groundDetailReq    `json:"ground"`
	Dining    *diningDetailReq    `json:"dining"`
	Excursion *excursionDetailReq `json:"excursion"`
	IceCream  *iceCreamDetailReq  `json:"ice_cream"`
	Meeting   *meetingDetailReq   `json:"meeting"`
	Event     *eventDetailReq     `json:"event"`

	VehicleHire *vehicleHireDetailReq `json:"vehicle_hire"`
	Parking     *parkingDetailReq     `json:"parking"`
}

type flightDetailReq struct {
	Ident        string     `json:"ident"`
	ICAO24       *string    `json:"icao24"`
	Callsign     string     `json:"callsign"`
	ScheduledOut time.Time  `json:"scheduled_out"`
	ScheduledIn  time.Time  `json:"scheduled_in"`
	EstimatedOut *time.Time `json:"estimated_out"`
	EstimatedIn  *time.Time `json:"estimated_in"`
	ActualOut    *time.Time `json:"actual_out"`
	ActualIn     *time.Time `json:"actual_in"`
	OriginIATA   string     `json:"origin_iata"`
	DestIATA     string     `json:"dest_iata"`
	FlightStatus string     `json:"flight_status"`
}

type hotelDetailReq struct {
	PropertyName     string  `json:"property_name"`
	Address          string  `json:"address"`
	Phone            string  `json:"phone"`
	RoomType         string  `json:"room_type"`
	Kind             string  `json:"kind"`
	Guests           *int    `json:"guests"`
	StandardCheckin  *string `json:"standard_checkin"`
	StandardCheckout *string `json:"standard_checkout"`
}

type trainDetailReq struct {
	Operator  string `json:"operator"`
	ServiceNo string `json:"service_no"`
	Coach     string `json:"coach"`
	Seat      string `json:"seat"`
	Class     string `json:"class"`
	Platform  string `json:"platform"`
}

type groundDetailReq struct {
	Provider string `json:"provider"`
	Phone    string `json:"phone"`
	Vehicle  string `json:"vehicle"`
	Driver   string `json:"driver"`
	Pax      *int   `json:"pax"`
}

type diningDetailReq struct {
	PartySize       *int   `json:"party_size"`
	ReservationName string `json:"reservation_name"`
	Phone           string `json:"phone"`
}

type excursionDetailReq struct {
	Provider    string `json:"provider"`
	TicketCount *int   `json:"ticket_count"`
}

type iceCreamDetailReq struct {
	Rating      int    `json:"rating"`
	WhatOrdered string `json:"what_ordered"`
}

type meetingDetailReq struct {
	Location  string `json:"location"`
	Organiser string `json:"organiser"`
	Platform  string `json:"platform"`
}

type eventDetailReq struct {
	Performer string `json:"performer"`
	Category  string `json:"category"`
	VenueArea string `json:"venue_area"`
	URL       string `json:"url"`
}

// vehicleHireDetailReq mirrors api.VehicleHireDetailDTO for a create request.
// ExcessAmount and DepositAmount stay pointers so "not stated" (nil) stays
// distinct from a genuine zero excess/deposit.
type vehicleHireDetailReq struct {
	Category        string   `json:"category"`
	Vehicle         string   `json:"vehicle"`
	Transmission    string   `json:"transmission"`
	FuelPolicy      string   `json:"fuel_policy"`
	Mileage         string   `json:"mileage"`
	ExcessAmount    *float64 `json:"excess_amount"`
	ExcessCurrency  string   `json:"excess_currency"`
	DepositAmount   *float64 `json:"deposit_amount"`
	DepositCurrency string   `json:"deposit_currency"`
}

// parkingDetailReq mirrors api.ParkingDetailDTO for a create request. It must
// carry every DTO field: decode() refuses unknown fields, and the ingest
// confirm path posts a proposed part's DTO straight back here.
type parkingDetailReq struct {
	CarPark      string `json:"car_park"`
	Operator     string `json:"operator"`
	Terminal     string `json:"terminal"`
	Bay          string `json:"bay"`
	EntryCode    string `json:"entry_code"`
	Service      string `json:"service"`
	Registration string `json:"registration"`
}

type createPlanReq struct {
	Type            string             `json:"type"`
	Title           string             `json:"title"`
	ConfirmationRef string             `json:"confirmation_ref"`
	TicketNumber    string             `json:"ticket_number"`
	Notes           string             `json:"notes"`
	Source          string             `json:"source"`
	CostAmount      *float64           `json:"cost_amount,omitempty"`
	CostCurrency    string             `json:"cost_currency"`
	SupplierName    string             `json:"supplier_name"`
	ContactEmail    string             `json:"contact_email"`
	ContactPhone    string             `json:"contact_phone"`
	Website         string             `json:"website"`
	PassengerIDs    []int64            `json:"passenger_ids"`
	Visibility      *planVisibilityReq `json:"visibility"`
	Links           []planLinkReq      `json:"links"`
	Parts           []planPartReq      `json:"parts"`
}

type updatePlanReq struct {
	Title           *string  `json:"title,omitempty"`
	ConfirmationRef *string  `json:"confirmation_ref,omitempty"`
	TicketNumber    *string  `json:"ticket_number,omitempty"`
	Notes           *string  `json:"notes,omitempty"`
	CostAmount      *float64 `json:"cost_amount,omitempty"`
	CostCurrency    *string  `json:"cost_currency,omitempty"`
	SupplierName    *string  `json:"supplier_name,omitempty"`
	ContactEmail    *string  `json:"contact_email,omitempty"`
	ContactPhone    *string  `json:"contact_phone,omitempty"`
	Website         *string  `json:"website,omitempty"`
	// Links, when present, replaces the plan's links wholesale.
	Links *[]planLinkReq `json:"links,omitempty"`
}

type planVisibilityReq struct {
	Mode    string  `json:"mode"`
	UserIDs []int64 `json:"user_ids"`
}

type updatePlanPartReq struct {
	StartsAt      *time.Time `json:"starts_at,omitempty"`
	EndsAt        *time.Time `json:"ends_at,omitempty"`
	StartTZ       *string    `json:"start_tz,omitempty"`
	EndTZ         *string    `json:"end_tz,omitempty"`
	StartTZSource *string    `json:"start_tz_source,omitempty"`
	EndTZSource   *string    `json:"end_tz_source,omitempty"`
	// StartLocal/EndLocal are wall-clock times at the zone sent alongside, or
	// at the part's current zone when none is sent.
	StartLocal   *string  `json:"start_local,omitempty"`
	EndLocal     *string  `json:"end_local,omitempty"`
	StartLabel   *string  `json:"start_label,omitempty"`
	StartLat     *float64 `json:"start_lat,omitempty"`
	StartLon     *float64 `json:"start_lon,omitempty"`
	StartAddress *string  `json:"start_address,omitempty"`
	EndLabel     *string  `json:"end_label,omitempty"`
	EndLat       *float64 `json:"end_lat,omitempty"`
	EndLon       *float64 `json:"end_lon,omitempty"`
	EndAddress   *string  `json:"end_address,omitempty"`
	Status       *string  `json:"status,omitempty"`

	// Coords pin flags: a manual lat/lon override the geocoder must not touch.
	// Setting one true (with explicit coords) opts that endpoint out of
	// geocoding; setting it false reverts to address-derived coordinates.
	StartCoordsPinned *bool `json:"start_coords_pinned,omitempty"`
	EndCoordsPinned   *bool `json:"end_coords_pinned,omitempty"`

	// Flight carries a flight part's route/identity edit (PRD: flight route
	// labels & editing). Changing the ident re-resolves the flight; the
	// origin/dest IATA are only honoured for an unresolved flight.
	Flight *flightEditReq `json:"flight,omitempty"`

	// IceCream carries an edit to the rating / what-ordered note, so an
	// ice-cream find can be scored after the visit. A nil field is unchanged.
	IceCream *iceCreamEditReq `json:"ice_cream,omitempty"`

	// The remaining per-type detail edits, applied only to a part of the
	// matching type. A nil field within each leaves that column unchanged.
	Hotel     *hotelEditReq     `json:"hotel,omitempty"`
	Train     *trainEditReq     `json:"train,omitempty"`
	Ground    *groundEditReq    `json:"ground,omitempty"`
	Dining    *diningEditReq    `json:"dining,omitempty"`
	Excursion *excursionEditReq `json:"excursion,omitempty"`

	// VehicleHire carries an edit to the self-drive rental satellite, applied
	// only to a part of the matching type. A nil field within it leaves that
	// column unchanged.
	VehicleHire *vehicleHireEditReq `json:"vehicle_hire,omitempty"`

	// Parking carries an edit to the car park satellite, applied only to a
	// parking part. A nil field within it leaves that column unchanged.
	Parking *parkingEditReq `json:"parking,omitempty"`
}

// iceCreamEditReq is the editable subset of an ice-cream stop. A nil field
// leaves it unchanged; the rating is clamped to 0–5 server-side.
type iceCreamEditReq struct {
	Rating      *int    `json:"rating,omitempty"`
	WhatOrdered *string `json:"what_ordered,omitempty"`
}

// hotelEditReq is the editable subset of a hotel satellite. A nil field leaves
// that column unchanged.
type hotelEditReq struct {
	PropertyName *string `json:"property_name,omitempty"`
	Phone        *string `json:"phone,omitempty"`
	RoomType     *string `json:"room_type,omitempty"`
	Kind         *string `json:"kind,omitempty"`
	Guests       *int    `json:"guests,omitempty"`
}

// trainEditReq is the editable subset of a train satellite.
type trainEditReq struct {
	Operator  *string `json:"operator,omitempty"`
	ServiceNo *string `json:"service_no,omitempty"`
	Coach     *string `json:"coach,omitempty"`
	Seat      *string `json:"seat,omitempty"`
	Class     *string `json:"class,omitempty"`
	Platform  *string `json:"platform,omitempty"`
}

// groundEditReq is the editable subset of a ground-transport satellite.
type groundEditReq struct {
	Provider *string `json:"provider,omitempty"`
	Phone    *string `json:"phone,omitempty"`
	Vehicle  *string `json:"vehicle,omitempty"`
	Driver   *string `json:"driver,omitempty"`
	Pax      *int    `json:"pax,omitempty"`
}

// diningEditReq is the editable subset of a dining satellite.
type diningEditReq struct {
	PartySize       *int    `json:"party_size,omitempty"`
	ReservationName *string `json:"reservation_name,omitempty"`
	Phone           *string `json:"phone,omitempty"`
}

// excursionEditReq is the editable subset of an excursion satellite.
type excursionEditReq struct {
	Provider    *string `json:"provider,omitempty"`
	TicketCount *int    `json:"ticket_count,omitempty"`
}

// vehicleHireEditReq is the editable subset of a vehicle-hire satellite. A nil
// field leaves that column unchanged; ExcessAmount/DepositAmount can be set or
// corrected but not cleared back to NULL, mirroring UpdateVehicleHireDetail.
type vehicleHireEditReq struct {
	Category        *string  `json:"category,omitempty"`
	Vehicle         *string  `json:"vehicle,omitempty"`
	Transmission    *string  `json:"transmission,omitempty"`
	FuelPolicy      *string  `json:"fuel_policy,omitempty"`
	Mileage         *string  `json:"mileage,omitempty"`
	ExcessAmount    *float64 `json:"excess_amount,omitempty"`
	ExcessCurrency  *string  `json:"excess_currency,omitempty"`
	DepositAmount   *float64 `json:"deposit_amount,omitempty"`
	DepositCurrency *string  `json:"deposit_currency,omitempty"`
}

// parkingEditReq is the editable subset of a parking satellite. A nil field
// leaves that column unchanged.
type parkingEditReq struct {
	CarPark      *string `json:"car_park,omitempty"`
	Operator     *string `json:"operator,omitempty"`
	Terminal     *string `json:"terminal,omitempty"`
	Bay          *string `json:"bay,omitempty"`
	EntryCode    *string `json:"entry_code,omitempty"`
	Service      *string `json:"service,omitempty"`
	Registration *string `json:"registration,omitempty"`
}

// flightEditReq is the editable subset of a flight's route. A nil field leaves
// it unchanged. The ident is the flight's identity (changing it re-resolves);
// the IATAs are the manual route, applied only when the flight is unresolved.
type flightEditReq struct {
	Ident      *string `json:"ident,omitempty"`
	OriginIATA *string `json:"origin_iata,omitempty"`
	DestIATA   *string `json:"dest_iata,omitempty"`
}

type moveReq struct {
	TripID int64 `json:"trip_id"`
}

type linkReq struct {
	PlanIDs []int64 `json:"plan_ids"`
}

type planUserIDReq struct {
	UserID int64 `json:"user_id"`
}

var validPlanTypes = map[string]bool{
	"flight": true, "train": true, "hotel": true,
	"ground": true, "dining": true, "excursion": true, "ice_cream": true,
	"meeting": true, "event": true, "vehicle_hire": true, "parking": true,
}

func (a *API) createPlan(w http.ResponseWriter, r *http.Request) {
	tripID, err := pathID(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "Invalid ID.")
		return
	}
	me := auth.UserFrom(r.Context())
	if err := a.requireTripEdit(r.Context(), tripID, me, w); err != nil {
		return
	}
	var in createPlanReq
	if err := decode(r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if !validPlanTypes[in.Type] {
		writeError(w, http.StatusBadRequest, "Invalid plan type.")
		return
	}
	links, err := validatePlanLinks(in.Links)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	parts := make([]store.CreatePlanPartPayload, 0, len(in.Parts))
	for i := range in.Parts {
		if err := applyLocalTimes(&in.Parts[i]); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		parts = append(parts, toCreatePartPayload(in.Type, in.Parts[i]))
	}
	plan, err := a.Store.CreatePlan(r.Context(), store.CreatePlanPayload{
		TripID:          tripID,
		Type:            in.Type,
		Title:           in.Title,
		ConfirmationRef: in.ConfirmationRef,
		TicketNumber:    in.TicketNumber,
		Notes:           in.Notes,
		Source:          in.Source,
		CostAmount:      in.CostAmount,
		CostCurrency:    in.CostCurrency,
		SupplierName:    in.SupplierName,
		ContactEmail:    in.ContactEmail,
		ContactPhone:    in.ContactPhone,
		Website:         in.Website,
		Links:           links,
		Parts:           parts,
	}, me.ID)
	if err != nil {
		if errors.Is(err, store.ErrInvalidZone) {
			writeError(w, http.StatusBadRequest, "Invalid time zone.")
			return
		}
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	for _, uid := range in.PassengerIDs {
		// A passenger becomes a trip viewer (via the read-time friend gate), so
		// each must be an accepted/invited friend of the actor — the same check
		// the dedicated addPlanPassenger endpoint enforces. Without this, an
		// editor could expose the trip to an arbitrary user id at create time.
		if err := a.requireFriendTarget(r.Context(), me, uid, w); err != nil {
			return
		}
		if err := a.Store.AddPlanPassenger(r.Context(), plan.ID, uid); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	if in.Visibility != nil {
		mode := in.Visibility.Mode
		if mode == "everyone" {
			mode = ""
		}
		if err := a.Store.SetPlanVisibility(r.Context(), plan.ID, mode, in.Visibility.UserIDs); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	dto, err := a.planDTO(r.Context(), plan.ID, me.ID)
	if err != nil {
		handleStoreErr(w, err)
		return
	}
	a.publishPlanUpdated(r.Context(), tripID, plan.ID)
	a.geocodePlanAsync(tripID, plan.ID)
	a.resolveFlightCoordsAsync(tripID, plan.ID)
	writeJSON(w, http.StatusCreated, dto)
}

func (a *API) updatePlan(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "Invalid ID.")
		return
	}
	me := auth.UserFrom(r.Context())
	if err := a.requirePlanEdit(r.Context(), id, me, w); err != nil {
		return
	}
	var in updatePlanReq
	if err := decode(r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var links *[]store.PlanLinkInput
	if in.Links != nil {
		ls, err := validatePlanLinks(*in.Links)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		links = &ls
	}
	if _, err := a.Store.UpdatePlan(r.Context(), id, store.UpdatePlanPayload{
		Title:           in.Title,
		ConfirmationRef: in.ConfirmationRef,
		TicketNumber:    in.TicketNumber,
		Notes:           in.Notes,
		CostAmount:      in.CostAmount,
		CostCurrency:    in.CostCurrency,
		SupplierName:    in.SupplierName,
		ContactEmail:    in.ContactEmail,
		ContactPhone:    in.ContactPhone,
		Website:         in.Website,
		Links:           links,
	}); err != nil {
		handleStoreErr(w, err)
		return
	}
	dto, err := a.planDTO(r.Context(), id, me.ID)
	if err != nil {
		handleStoreErr(w, err)
		return
	}
	a.publishPlanUpdated(r.Context(), dto.TripID, id)
	writeJSON(w, http.StatusOK, dto)
}

func (a *API) deletePlan(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "Invalid ID.")
		return
	}
	me := auth.UserFrom(r.Context())
	if err := a.requirePlanEdit(r.Context(), id, me, w); err != nil {
		return
	}
	// Resolve the trip id + visibility set before the delete; both are gone
	// once the plan row (and its plan_visibility rows) are removed.
	plan, err := a.Store.PlanByID(r.Context(), id)
	if err != nil {
		handleStoreErr(w, err)
		return
	}
	// Sweep the attachment blobs before the rows cascade away with the plan —
	// the DB can't reach the object store. Best-effort: a left-over blob is a
	// harmless orphan, so a sweep error doesn't block the delete.
	var blobKeys []string
	if a.Attachments != nil {
		if keys, kerr := a.Store.StorageKeysByPlan(r.Context(), id); kerr == nil {
			blobKeys = keys
		}
	}
	a.publishPlanDeleted(r.Context(), plan.TripID, id)
	if err := a.Store.DeletePlan(r.Context(), id); err != nil {
		handleStoreErr(w, err)
		return
	}
	for _, key := range blobKeys {
		if derr := a.Attachments.Delete(r.Context(), key); derr != nil {
			slog.Error("attachment blob cleanup failed on plan delete", "err", derr, "key", key)
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) addPlanPassenger(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "Invalid ID.")
		return
	}
	me := auth.UserFrom(r.Context())
	if err := a.requirePlanEdit(r.Context(), id, me, w); err != nil {
		return
	}
	var in planUserIDReq
	if err := decode(r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if in.UserID == 0 {
		writeError(w, http.StatusBadRequest, "Missing user_id.")
		return
	}
	// A passenger becomes a trip viewer (via DB trigger), so they must be an
	// accepted friend of the actor — matching the FE picker (spec §6.4) and
	// preventing an editor from exposing the trip to an arbitrary user id.
	if err := a.requireFriendTarget(r.Context(), me, in.UserID, w); err != nil {
		return
	}
	// The DB trigger ensures the passenger becomes a trip viewer.
	if err := a.Store.AddPlanPassenger(r.Context(), id, in.UserID); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	dto, err := a.planDTO(r.Context(), id, me.ID)
	if err != nil {
		handleStoreErr(w, err)
		return
	}
	a.publishPlanUpdated(r.Context(), dto.TripID, id)
	writeJSON(w, http.StatusOK, dto)
}

func (a *API) removePlanPassenger(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "Invalid ID.")
		return
	}
	uid, err := pathID(r, "userId")
	if err != nil {
		writeError(w, http.StatusBadRequest, "Invalid user ID.")
		return
	}
	me := auth.UserFrom(r.Context())
	if err := a.requirePlanEdit(r.Context(), id, me, w); err != nil {
		return
	}
	if err := a.Store.RemovePlanPassenger(r.Context(), id, uid); err != nil {
		handleStoreErr(w, err)
		return
	}
	if plan, err := a.Store.PlanByID(r.Context(), id); err == nil {
		a.publishPlanUpdated(r.Context(), plan.TripID, id)
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) setPlanVisibility(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "Invalid ID.")
		return
	}
	me := auth.UserFrom(r.Context())
	if err := a.requirePlanEdit(r.Context(), id, me, w); err != nil {
		return
	}
	var in planVisibilityReq
	if err := decode(r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	mode := in.Mode
	switch mode {
	case "everyone", "":
		mode = ""
	case "hidden_from", "only_visible_to":
		// ok
	default:
		writeError(w, http.StatusBadRequest, "Invalid visibility mode.")
		return
	}
	if err := a.Store.SetPlanVisibility(r.Context(), id, mode, in.UserIDs); err != nil {
		handleStoreErr(w, err)
		return
	}
	dto, err := a.planDTO(r.Context(), id, me.ID)
	if err != nil {
		handleStoreErr(w, err)
		return
	}
	a.publishPlanUpdated(r.Context(), dto.TripID, id)
	writeJSON(w, http.StatusOK, dto)
}

// movePlan reassigns a plan to another trip. Requires editor rights on BOTH the
// source and destination trips (spec §4).
func (a *API) movePlan(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "Invalid ID.")
		return
	}
	var in moveReq
	if err := decode(r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if in.TripID == 0 {
		writeError(w, http.StatusBadRequest, "Missing trip_id.")
		return
	}
	me := auth.UserFrom(r.Context())
	// Editor on the source trip (the plan's current trip).
	if err := a.requirePlanEdit(r.Context(), id, me, w); err != nil {
		return
	}
	// Editor on the destination trip.
	if err := a.requireTripEdit(r.Context(), in.TripID, me, w); err != nil {
		return
	}
	// Capture the source trip before the move so its members can be told their
	// timeline lost a plan (trip.updated). nil is benign — we just skip it.
	var sourceTripID int64
	if src, err := a.Store.PlanByID(r.Context(), id); err == nil {
		sourceTripID = src.TripID
	}
	if err := a.Store.MovePlan(r.Context(), id, in.TripID); err != nil {
		handleStoreErr(w, err)
		return
	}
	dto, err := a.planDTO(r.Context(), id, me.ID)
	if err != nil {
		handleStoreErr(w, err)
		return
	}
	a.publishPlanUpdated(r.Context(), dto.TripID, id)
	if sourceTripID != 0 && sourceTripID != dto.TripID {
		a.publishTripUpdated(r.Context(), sourceTripID)
	}
	writeJSON(w, http.StatusOK, dto)
}

// linkPlans folds the plans named in the body into the path plan (the primary),
// making one multi-part booking (issue #12). The actor must be an editor of the
// primary's trip and of every absorbed plan; the store re-validates that all
// plans share the trip and a link-eligible type.
func (a *API) linkPlans(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "Invalid ID.")
		return
	}
	var in linkReq
	if err := decode(r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if len(in.PlanIDs) == 0 {
		writeError(w, http.StatusBadRequest, "Missing plan_ids.")
		return
	}
	me := auth.UserFrom(r.Context())
	if err := a.requirePlanEdit(r.Context(), id, me, w); err != nil {
		return
	}
	for _, pid := range in.PlanIDs {
		if err := a.requirePlanEdit(r.Context(), pid, me, w); err != nil {
			return
		}
	}
	// Capture the absorbed plans' trips before they vanish so their members can
	// be told the timeline lost a plan.
	absorbed := make(map[int64]int64, len(in.PlanIDs)) // planID -> tripID
	for _, pid := range in.PlanIDs {
		if p, err := a.Store.PlanByID(r.Context(), pid); err == nil {
			absorbed[pid] = p.TripID
		}
	}
	if err := a.Store.LinkPlans(r.Context(), id, in.PlanIDs); err != nil {
		// The plans were authorised above, so a not-found here means a bad id in
		// the body; everything else is a validation failure. Either way, don't
		// echo raw store/DB errors to the client.
		if errors.Is(err, store.ErrNotFound) {
			writeError(w, http.StatusNotFound, "Plan not found.")
			return
		}
		writeError(w, http.StatusBadRequest, "Cannot link the selected bookings.")
		return
	}
	dto, err := a.planDTO(r.Context(), id, me.ID)
	if err != nil {
		handleStoreErr(w, err)
		return
	}
	for pid, tripID := range absorbed {
		a.publishPlanDeleted(r.Context(), tripID, pid)
	}
	a.publishPlanUpdated(r.Context(), dto.TripID, id)
	writeJSON(w, http.StatusOK, dto)
}

// splitPlanPart separates one leg of a multi-part booking into its own plan
// (issue #12), returning the new plan. The new plan copies the parent's audience
// (passengers + visibility) so privacy is never widened.
func (a *API) splitPlanPart(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "Invalid ID.")
		return
	}
	me := auth.UserFrom(r.Context())
	if err := a.requirePartEdit(r.Context(), id, me, w); err != nil {
		return
	}
	newID, parentID, err := a.Store.SplitPlanPart(r.Context(), id)
	if err != nil {
		if errors.Is(err, store.ErrNotSplittable) {
			writeError(w, http.StatusBadRequest, "Plan has only one part to split.")
			return
		}
		handleStoreErr(w, err)
		return
	}
	dto, err := a.planDTO(r.Context(), newID, me.ID)
	if err != nil {
		handleStoreErr(w, err)
		return
	}
	a.publishPlanUpdated(r.Context(), dto.TripID, parentID)
	a.publishPlanUpdated(r.Context(), dto.TripID, newID)
	writeJSON(w, http.StatusCreated, dto)
}

func (a *API) updatePlanPart(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "Invalid ID.")
		return
	}
	me := auth.UserFrom(r.Context())
	if err := a.requirePartEdit(r.Context(), id, me, w); err != nil {
		return
	}
	var in updatePlanPartReq
	if err := decode(r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if in.StartLocal != nil || in.EndLocal != nil {
		cur, cerr := a.Store.PlanPartByID(r.Context(), id)
		if cerr != nil {
			handleStoreErr(w, cerr)
			return
		}
		if err := resolveLocalEdit(&in, cur.StartTZ, cur.EndTZ); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	// A changed address is re-located via the shared resolver (address →
	// name+country → airport label, judged by confidence), the same path the
	// backfill uses. Explicit coordinates in the request, if any, still win.
	if a.GeoResolver != nil {
		if cur, cerr := a.Store.PlanPartByID(r.Context(), id); cerr == nil {
			// The owning trip's country biases an ambiguous bare airport name to
			// the right country. Best-effort: a miss just means no bias.
			tripCountry, _ := a.Store.TripCountryByPlan(r.Context(), cur.PlanID)
			startLabel := cur.StartLabel
			if in.StartLabel != nil {
				startLabel = *in.StartLabel
			}
			endLabel := cur.EndLabel
			if in.EndLabel != nil {
				endLabel = *in.EndLabel
			}
			// A pinned endpoint keeps its manual coordinates untouched; only an
			// unpinned one is (re)geocoded — when its address changed, or when the
			// user just unpinned it (reverting a manual override to address-derived
			// coordinates). Explicit coordinates in the request always win.
			startPinned := cur.StartCoordsPinned
			if in.StartCoordsPinned != nil {
				startPinned = *in.StartCoordsPinned
			}
			endPinned := cur.EndCoordsPinned
			if in.EndCoordsPinned != nil {
				endPinned = *in.EndCoordsPinned
			}
			startUnpinned := in.StartCoordsPinned != nil && !*in.StartCoordsPinned && cur.StartCoordsPinned
			endUnpinned := in.EndCoordsPinned != nil && !*in.EndCoordsPinned && cur.EndCoordsPinned
			startAddr := cur.StartAddress
			if in.StartAddress != nil {
				startAddr = *in.StartAddress
			}
			endAddr := cur.EndAddress
			if in.EndAddress != nil {
				endAddr = *in.EndAddress
			}
			startAddrChanged := in.StartAddress != nil && *in.StartAddress != cur.StartAddress
			endAddrChanged := in.EndAddress != nil && *in.EndAddress != cur.EndAddress
			if !startPinned && in.StartLat == nil && startAddr != "" && (startAddrChanged || startUnpinned) {
				if lat, lon, ok := a.GeoResolver.Endpoint(r.Context(), cur.Type, startAddr, startLabel, tripCountry); ok {
					in.StartLat, in.StartLon = &lat, &lon
				}
			}
			if !endPinned && in.EndLat == nil && endAddr != "" && (endAddrChanged || endUnpinned) {
				if lat, lon, ok := a.GeoResolver.Endpoint(r.Context(), cur.Type, endAddr, endLabel, tripCountry); ok {
					in.EndLat, in.EndLon = &lat, &lon
				}
			}
		}
	}
	payload := store.UpdatePlanPartPayload{
		StartsAt:          in.StartsAt,
		EndsAt:            in.EndsAt,
		StartTZ:           in.StartTZ,
		EndTZ:             in.EndTZ,
		StartTZSource:     in.StartTZSource,
		EndTZSource:       in.EndTZSource,
		StartLabel:        in.StartLabel,
		StartLat:          in.StartLat,
		StartLon:          in.StartLon,
		StartAddress:      in.StartAddress,
		EndLabel:          in.EndLabel,
		EndLat:            in.EndLat,
		EndLon:            in.EndLon,
		EndAddress:        in.EndAddress,
		Status:            in.Status,
		StartCoordsPinned: in.StartCoordsPinned,
		EndCoordsPinned:   in.EndCoordsPinned,
	}
	// Pinning a location moves the part to that place's zone, keeping the
	// wall-clock times it showed (a hotel saved in the wrong zone).
	if pinsNewPlace(in) {
		if cur, cerr := a.Store.PlanPartByID(r.Context(), id); cerr == nil {
			pinZones(cur, in, &payload)
		}
	}
	part, err := a.Store.UpdatePlanPart(r.Context(), id, payload)
	if err != nil {
		handleStoreErr(w, err)
		return
	}
	// A flight part's plan_parts times and its flight_details schedule are two
	// views of the same thing, but only the first was written here: a traveller
	// who corrected a flight's date left flight_details on the old one, and the
	// poller then spent every tick asking the provider about a day the flight
	// never flew. Done before the flight edit below so a re-resolve triggered in
	// the same request looks up the corrected date, and so provider data still
	// wins where both apply; the edit is passed in so floating times are
	// anchored at the airports it is about to set, not the ones it replaces.
	if part.Type == "flight" && (in.StartsAt != nil || in.EndsAt != nil) {
		if err := a.syncFlightSchedule(r.Context(), id, part, in.Flight); err != nil {
			handleStoreErr(w, err)
			return
		}
	}
	// A flight route/identity edit is applied after the generic part update so
	// a re-resolve's regenerated labels win over any label sent in the same
	// request. Reload the part afterwards so the DTO reflects the new route.
	if in.Flight != nil {
		if err := a.applyFlightEdit(r.Context(), id, part, *in.Flight); err != nil {
			handleStoreErr(w, err)
			return
		}
		if part, err = a.Store.PlanPartByID(r.Context(), id); err != nil {
			handleStoreErr(w, err)
			return
		}
	}
	// An ice-cream rating / what-ordered edit. Only ice-cream parts carry the
	// satellite; the store upserts so a part predating the detail still takes it.
	if in.IceCream != nil && part.Type == "ice_cream" {
		up := store.IceCreamDetailUpdate{WhatOrdered: in.IceCream.WhatOrdered}
		if in.IceCream.Rating != nil {
			rating := *in.IceCream.Rating
			if rating < 0 {
				rating = 0
			} else if rating > 5 {
				rating = 5
			}
			up.Rating = &rating
		}
		if err := a.Store.UpdateIceCreamDetail(r.Context(), id, up); err != nil {
			handleStoreErr(w, err)
			return
		}
	}
	// A vehicle-hire detail edit, guarded to a vehicle_hire part so a stray
	// vehicle_hire block posted against another part type (e.g. hotel) is
	// silently ignored rather than written to the wrong satellite.
	if in.VehicleHire != nil && part.Type == "vehicle_hire" {
		up := store.VehicleHireDetailUpdate{
			Category:        in.VehicleHire.Category,
			Vehicle:         in.VehicleHire.Vehicle,
			Transmission:    in.VehicleHire.Transmission,
			FuelPolicy:      in.VehicleHire.FuelPolicy,
			Mileage:         in.VehicleHire.Mileage,
			ExcessAmount:    in.VehicleHire.ExcessAmount,
			ExcessCurrency:  in.VehicleHire.ExcessCurrency,
			DepositAmount:   in.VehicleHire.DepositAmount,
			DepositCurrency: in.VehicleHire.DepositCurrency,
		}
		if err := a.Store.UpdateVehicleHireDetail(r.Context(), id, up); err != nil {
			handleStoreErr(w, err)
			return
		}
	}
	// The remaining per-type detail edits. Each is applied only to a part of the
	// matching type (a hotel edit on a dining part is ignored), and the store
	// upserts so a part predating its satellite still takes the edit. partDTO
	// reloads the satellite below, so the response reflects the change.
	if err := a.applyPartDetailEdit(r.Context(), id, part.Type, in); err != nil {
		handleStoreErr(w, err)
		return
	}
	dto, err := a.partDTO(r.Context(), part)
	if err != nil {
		handleStoreErr(w, err)
		return
	}
	if planID, tripID, err := a.Store.PlanIDForPart(r.Context(), id); err == nil {
		a.publishPlanUpdated(r.Context(), tripID, planID)
	}
	writeJSON(w, http.StatusOK, dto)
}

// startPinned and endPinned report whether the request pins new coordinates
// for that end.
func startPinned(in updatePlanPartReq) bool {
	return in.StartCoordsPinned != nil && *in.StartCoordsPinned && in.StartLat != nil && in.StartLon != nil
}

func endPinned(in updatePlanPartReq) bool {
	return in.EndCoordsPinned != nil && *in.EndCoordsPinned && in.EndLat != nil && in.EndLon != nil
}

// pinsNewPlace reports whether the request pins coordinates for either end,
// so the pin path needs the current part.
func pinsNewPlace(in updatePlanPartReq) bool {
	return startPinned(in) || endPinned(in)
}

// pinZones re-derives the zone of each end whose coordinates the request pins,
// unless the request sets that end's zone or source itself. The zone is
// confirmed (the item's own place) even when it matches the current one, so
// pinning upgrades an inferred zone. A changed zone moves the end's time so its
// wall-clock reading is kept, unless the request also sets that time or the
// end is unknown (already a true instant, so it keeps the instant). An end
// with no coordinates of its own (a hotel's checkout) follows the start, as
// in geocode.ResolvePartTZ.
//
// Moving the instant of an end that is not floating (a confirmed or inferred
// zone) is deliberate, not an oversight: the spec's pinning rule is that
// pinning a place "keeps the wall-clock time and marks the source confirmed",
// so the time the user entered stays on the clock and the new zone moves the
// instant beneath it. Only an unknown end, whose instant is already true,
// keeps its instant.
func pinZones(cur *store.PlanPart, in updatePlanPartReq, pl *store.UpdatePlanPartPayload) {
	if startPinned(in) && in.StartTZ == nil && in.StartTZSource == nil {
		if tz, _ := timing.Infer(timing.Hints{Lat: in.StartLat, Lon: in.StartLon}); tz != "" {
			pl.StartTZ, pl.StartTZSource = rezone(tz)
			if in.StartsAt == nil && tz != cur.StartTZ && cur.StartTZSource != string(timing.Unknown) {
				t := keepWallClock(cur.StartsAt, cur.StartTZ, tz)
				pl.StartsAt = &t
			}
		}
	}
	if cur.EndsAt == nil || in.EndTZ != nil || in.EndTZSource != nil {
		return
	}
	var lat, lon *float64
	switch {
	case endPinned(in):
		lat, lon = in.EndLat, in.EndLon
	case startPinned(in) && cur.EndLat == nil && in.EndLat == nil && endFollowsStart(cur):
		lat, lon = in.StartLat, in.StartLon
	default:
		return
	}
	if tz, _ := timing.Infer(timing.Hints{Lat: lat, Lon: lon}); tz != "" {
		pl.EndTZ, pl.EndTZSource = rezone(tz)
		if in.EndsAt == nil && tz != cur.EndTZ && cur.EndTZSource != string(timing.Unknown) {
			t := keepWallClock(*cur.EndsAt, cur.EndTZ, tz)
			pl.EndsAt = &t
		}
	}
}

// endFollowsStart reports whether an end with no coordinates of its own takes
// the start's new zone: only when it has no zone yet or shares the start's,
// so an end with its own different zone (a transfer's destination) is kept.
func endFollowsStart(cur *store.PlanPart) bool {
	src := timing.Source(cur.EndTZSource)
	return src == timing.Floating || src == timing.Unknown || cur.EndTZ == cur.StartTZ
}

// rezone returns the payload values for a zone found from the item's own
// coordinates.
func rezone(tz string) (*string, *string) {
	src := string(timing.Confirmed)
	return &tz, &src
}

// keepWallClock returns the instant in newTZ that reads the same wall-clock
// time as t does in oldTZ (UTC when oldTZ is empty). A time that newTZ skips
// for a daylight-saving change falls back to timing.Anchor's normalised
// instant, since the part must land somewhere.
//
// It re-anchors a non-floating end on purpose: pinZones calls it under the
// spec's pinning rule ("keeps the wall-clock time and marks the source
// confirmed"), which puts the wall-clock reading ahead of the old instant.
func keepWallClock(t time.Time, oldTZ, newTZ string) time.Time {
	loc := time.UTC
	if oldTZ != "" {
		if l, err := time.LoadLocation(oldTZ); err == nil {
			loc = l
		}
	}
	lt := t.In(loc)
	sub := time.Duration(lt.Second())*time.Second + time.Duration(lt.Nanosecond())
	if at, err := timing.LocalInstant(lt.Year(), lt.Month(), lt.Day(), lt.Hour(), lt.Minute(), newTZ); err == nil {
		return at.Add(sub)
	}
	digits := time.Date(lt.Year(), lt.Month(), lt.Day(), lt.Hour(), lt.Minute(), lt.Second(), lt.Nanosecond(), time.UTC)
	at, _ := timing.Anchor(digits, newTZ)
	return at
}

// applyPartDetailEdit dispatches a per-type detail edit to the matching store
// upsert, guarded by the part's type so a mismatched detail block (e.g. a hotel
// edit posted against a dining part) is silently ignored rather than written.
func (a *API) applyPartDetailEdit(ctx context.Context, id int64, partType string, in updatePlanPartReq) error {
	switch partType {
	case "hotel":
		if in.Hotel != nil {
			return a.Store.UpdateHotelDetail(ctx, id, store.HotelDetailUpdate{
				PropertyName: in.Hotel.PropertyName,
				Phone:        in.Hotel.Phone,
				RoomType:     in.Hotel.RoomType,
				Kind:         in.Hotel.Kind,
				Guests:       clampNonNegative(in.Hotel.Guests),
			})
		}
	case "train":
		if in.Train != nil {
			return a.Store.UpdateTrainDetail(ctx, id, store.TrainDetailUpdate{
				Operator:  in.Train.Operator,
				ServiceNo: in.Train.ServiceNo,
				Coach:     in.Train.Coach,
				Seat:      in.Train.Seat,
				Class:     in.Train.Class,
				Platform:  in.Train.Platform,
			})
		}
	case "ground":
		if in.Ground != nil {
			return a.Store.UpdateGroundDetail(ctx, id, store.GroundDetailUpdate{
				Provider: in.Ground.Provider,
				Phone:    in.Ground.Phone,
				Vehicle:  in.Ground.Vehicle,
				Driver:   in.Ground.Driver,
				Pax:      clampNonNegative(in.Ground.Pax),
			})
		}
	case "dining":
		if in.Dining != nil {
			return a.Store.UpdateDiningDetail(ctx, id, store.DiningDetailUpdate{
				PartySize:       clampNonNegative(in.Dining.PartySize),
				ReservationName: in.Dining.ReservationName,
				Phone:           in.Dining.Phone,
			})
		}
	case "excursion":
		if in.Excursion != nil {
			return a.Store.UpdateExcursionDetail(ctx, id, store.ExcursionDetailUpdate{
				Provider:    in.Excursion.Provider,
				TicketCount: clampNonNegative(in.Excursion.TicketCount),
			})
		}
	case "parking":
		if in.Parking != nil {
			return a.Store.UpdateParkingDetail(ctx, id, store.ParkingDetailUpdate{
				CarPark:      in.Parking.CarPark,
				Operator:     in.Parking.Operator,
				Terminal:     in.Parking.Terminal,
				Bay:          in.Parking.Bay,
				EntryCode:    in.Parking.EntryCode,
				Service:      in.Parking.Service,
				Registration: in.Parking.Registration,
			})
		}
	}
	return nil
}

// clampNonNegative floors a nullable count at 0 so a stray negative from the
// client can't land in a guests/pax/party-size/ticket column. nil passes
// through (leave unchanged).
func clampNonNegative(n *int) *int {
	if n != nil && *n < 0 {
		zero := 0
		return &zero
	}
	return n
}

// syncFlightSchedule brings an unresolved flight's scheduled_out/scheduled_in
// back in line with the part's own times after a schedule edit.
//
// A provider-confirmed flight is left alone: its schedule is the baseline every
// delay is measured against, and the store guard enforces that regardless.
//
// When the request names no usable arrival, the old block time is carried
// across rather than the arrival being left where it was. Otherwise moving a
// departure later would leave an arrival before it — the degenerate shape that
// no arrival branch can ever terminate. A flight that had no arrival to begin
// with keeps having none, which is the honest answer rather than an invented
// one.
//
// edit is the same request's route/identity edit, or nil; floating ends are
// anchored in the zones of the airports it will leave the flight with.
func (a *API) syncFlightSchedule(ctx context.Context, partID int64, part *store.PlanPart, edit *flightEditReq) error {
	fd, err := a.Store.FlightDetailFor(ctx, partID)
	if err != nil || fd == nil {
		return err
	}
	if fd.Resolved {
		return nil
	}
	origin, dest := routeAfterEdit(fd, part, edit)
	if err := a.anchorFloatingFlightPart(ctx, partID, part, origin, dest); err != nil {
		return err
	}
	out := part.StartsAt
	in := out.Add(fd.ScheduledIn.Sub(fd.ScheduledOut))
	// An arrival equal to the departure is the stored form of "no arrival
	// known", so it is taken as given: treating it as absent would leave the
	// old block time here whilst the part itself says there is none, which is
	// the divergence this whole function exists to remove. Only an arrival
	// genuinely before the departure is refused, in favour of the carried block
	// time, since storing an inverted schedule helps nobody.
	if part.EndsAt != nil && !part.EndsAt.Before(out) {
		in = *part.EndsAt
	}
	if out.Equal(fd.ScheduledOut) && in.Equal(fd.ScheduledIn) {
		return nil
	}
	return a.Store.SyncFlightDetailSchedule(ctx, partID, out, in)
}

// anchorFloatingFlightPart anchors an unresolved flight part's floating ends in
// their airports' zones (the same rule as anchorFlightPart on create) and
// writes the result back to the part, so the part row and flight_details stay
// two views of the same instants: the poller and alerts read scheduled_out and
// scheduled_in as true instants, never wall-clock digits. part is updated in
// place. An end with no airport zone stays floating and its digits carry
// through as before. An arrival equal to the departure is the stored form of
// "no arrival known" and keeps that shape by taking the departure's anchoring.
// origin and dest are the airports to anchor at (see routeAfterEdit).
func (a *API) anchorFloatingFlightPart(ctx context.Context, partID int64, part *store.PlanPart, origin, dest flightAirport) error {
	var payload store.UpdatePlanPartPayload
	changed := false
	confirmed := string(timing.Confirmed)
	noArrival := part.EndsAt != nil && part.EndsAt.Equal(part.StartsAt)
	start, startOK := anchorFlightEnd(part.StartsAt, part.StartTZ, part.StartTZSource, origin.iata, origin.lat, origin.lon)
	if startOK {
		payload.StartsAt, payload.StartTZ, payload.StartTZSource = &start.at, &start.tz, &confirmed
		changed = true
	}
	if part.EndsAt != nil {
		// A departure-only flight never anchors its end on its own: a
		// different zone would pull the arrival away from the departure.
		var end anchoredEnd
		endOK := false
		if noArrival {
			end, endOK = start, startOK
		} else {
			end, endOK = anchorFlightEnd(*part.EndsAt, part.EndTZ, part.EndTZSource, dest.iata, dest.lat, dest.lon)
		}
		if endOK {
			payload.EndsAt, payload.EndTZ, payload.EndTZSource = &end.at, &end.tz, &confirmed
			changed = true
		}
	}
	if !changed {
		return nil
	}
	updated, err := a.Store.UpdatePlanPart(ctx, partID, payload)
	if err != nil {
		return err
	}
	*part = *updated
	return nil
}

// applyFlightEdit applies a flight part's route/identity edit. Changing the
// ident re-resolves the flight (resolve-or-fallback, never reject): on success
// the provider's route/schedule is adopted and the flight is marked resolved; on
// failure the last-known route is kept and the flight is marked unresolved so the
// poller retries and the user can correct the IATAs by hand. An IATA edit is
// honoured only for an unresolved flight (otherwise a re-resolve would clobber
// it), where it rewrites the route, regenerates the label, and recomputes (or
// clears) the airport's coordinates/timezone.
// part is the part as just saved by the caller, whose times and zone sources the
// manual-route path reads.
func (a *API) applyFlightEdit(ctx context.Context, partID int64, part *store.PlanPart, in flightEditReq) error {
	fd, err := a.Store.FlightDetailFor(ctx, partID)
	if err != nil {
		return err
	}
	if fd == nil {
		return nil // not a flight part — nothing to do
	}

	if newIdent, ok := changedIdent(fd, in); ok {
		date, ok := localDeparture(fd)
		if !ok {
			// No known origin airport: the date is the part's own start day,
			// by its zone and source (the digits' date when floating).
			date = timing.Day(timing.Block{At: part.StartsAt, TZ: part.StartTZ, Source: timing.Source(part.StartTZSource)}, "")
		}
		return a.reresolveFlightPart(ctx, partID, newIdent, date)
	}

	// IATA edits are only meaningful on an unresolved flight; for a tracked
	// flight the route is provider-owned and editing it would be clobbered.
	if !fd.Resolved {
		if up, changed := manualRouteUpdate(fd, part, in); changed {
			return a.Store.UpdateFlightPartRoute(ctx, partID, up)
		}
	}
	return nil
}

// changedIdent is the edit's normalised flight number when it names a new one,
// which makes applyFlightEdit re-resolve the flight and ignore any IATA edit.
func changedIdent(fd *store.FlightDetail, in flightEditReq) (string, bool) {
	if in.Ident == nil {
		return "", false
	}
	newIdent := normalizeIdent(*in.Ident)
	return newIdent, newIdent != "" && newIdent != fd.Ident
}

// flightAirport is one end's airport for anchoring: its code and the
// coordinates a zone falls back to when the code is not in the table.
type flightAirport struct {
	iata     string
	lat, lon *float64
}

// routeAfterEdit is the origin and destination a flight will have once edit
// (nil for none) has been applied by applyFlightEdit, which runs after the
// schedule sync: a hand-typed IATA change on an unresolved flight replaces that
// end's airport and coordinates (as manualRouteUpdate computes them), whilst a
// new ident re-resolves and ignores the codes, so the current route stands
// until the provider says otherwise.
func routeAfterEdit(fd *store.FlightDetail, part *store.PlanPart, edit *flightEditReq) (origin, dest flightAirport) {
	origin = flightAirport{fd.OriginIATA, part.StartLat, part.StartLon}
	dest = flightAirport{fd.DestIATA, part.EndLat, part.EndLon}
	if edit == nil || fd.Resolved {
		return origin, dest
	}
	if _, ok := changedIdent(fd, *edit); ok {
		return origin, dest
	}
	up, _ := manualRouteUpdate(fd, part, *edit)
	if up.OriginIATA != nil {
		origin = flightAirport{*up.OriginIATA, up.StartLat, up.StartLon}
	}
	if up.DestIATA != nil {
		dest = flightAirport{*up.DestIATA, up.EndLat, up.EndLon}
	}
	return origin, dest
}

// localDeparture is the flight's scheduled departure in its origin airport's
// zone, the date the provider matches on. ok is false when the airport is not
// known, because the date is then a guess.
func localDeparture(fd *store.FlightDetail) (t time.Time, ok bool) {
	tz, found := airports.LookupTZ(fd.OriginIATA)
	if !found {
		return time.Time{}, false
	}
	loc, err := time.LoadLocation(tz)
	if err != nil {
		return time.Time{}, false
	}
	return fd.ScheduledOut.In(loc), true
}

// reresolveFlightPart re-resolves a flight against a new ident and writes the
// result. Success adopts the provider's route; failure (or no resolver) keeps
// the last-known route and only records the new ident + unresolved state.
func (a *API) reresolveFlightPart(ctx context.Context, partID int64, ident string, date time.Time) error {
	if a.Resolver != nil {
		if rf, rerr := a.Resolver.Resolve(ctx, ident, date); rerr == nil {
			up := flightcoord.RouteUpdateFromResolved(rf)
			up.Ident = &ident
			return a.Store.UpdateFlightPartRoute(ctx, partID, up)
		}
	}
	notResolved := false
	return a.Store.UpdateFlightPartRoute(ctx, partID, store.FlightRouteUpdate{Ident: &ident, Resolved: &notResolved})
}

// normalizeIdent upper-cases and strips whitespace from a flight number, so
// "ba 286" and "BA286" canonicalise alike.
func normalizeIdent(s string) string {
	return flightident.Normalise(s)
}

// manualRouteUpdate builds the FlightRouteUpdate for a hand-typed IATA edit on
// an unresolved flight: it rewrites the changed leg's code, friendly label and
// timezone, and recomputes coordinates from the embedded table (clearing them
// when the new airport is off-table, so a stale pin doesn't linger). A zone the
// table names is confirmed, and an end that was floating (its digits are
// wall-clock time) is anchored in that zone, keeping the digits it showed. Any
// other end keeps its instant. The resolved flag is left untouched (stays
// false). Returns whether anything changed.
func manualRouteUpdate(fd *store.FlightDetail, part *store.PlanPart, in flightEditReq) (store.FlightRouteUpdate, bool) {
	var up store.FlightRouteUpdate
	changed := false
	if in.OriginIATA != nil {
		if code := strings.ToUpper(strings.TrimSpace(*in.OriginIATA)); code != fd.OriginIATA {
			label := airports.Label(code, "")
			up.OriginIATA, up.StartLabel = &code, &label
			if tz, ok := airports.LookupTZ(code); ok {
				up.StartTZ, up.StartTZSource, up.StartsAt = confirmAirportZone(tz, part.StartTZSource, &part.StartsAt)
			}
			up.StartLat, up.StartLon, up.ClearStartCoords = flightcoord.AirportCoords(code, 0, 0)
			changed = true
		}
	}
	if in.DestIATA != nil {
		if code := strings.ToUpper(strings.TrimSpace(*in.DestIATA)); code != fd.DestIATA {
			label := airports.Label(code, "")
			up.DestIATA, up.EndLabel = &code, &label
			if tz, ok := airports.LookupTZ(code); ok {
				up.EndTZ, up.EndTZSource, up.EndsAt = confirmAirportZone(tz, part.EndTZSource, part.EndsAt)
			}
			up.EndLat, up.EndLon, up.ClearEndCoords = flightcoord.AirportCoords(code, 0, 0)
			changed = true
		}
	}
	return up, changed
}

// confirmAirportZone is one end's zone, source and new instant when a hand-typed
// airport names zone tz. A floating end (curSrc) is anchored there, keeping the
// digits it showed; any other end keeps its instant (nil). If a floating time
// will not anchor, nothing is returned and the end is left as it was rather
// than labelled confirmed.
func confirmAirportZone(tz, curSrc string, cur *time.Time) (zone, src *string, at *time.Time) {
	if curSrc == string(timing.Floating) && cur != nil {
		a, ok := timing.Anchor(*cur, tz)
		if !ok {
			return nil, nil, nil
		}
		at = &a
	}
	c := string(timing.Confirmed)
	return &tz, &c, at
}

func (a *API) dismissPlanPart(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "Invalid ID.")
		return
	}
	me := auth.UserFrom(r.Context())
	if err := a.requirePartEdit(r.Context(), id, me, w); err != nil {
		return
	}
	if err := a.Store.DismissPlanPart(r.Context(), id); err != nil {
		handleStoreErr(w, err)
		return
	}
	if planID, tripID, err := a.Store.PlanIDForPart(r.Context(), id); err == nil {
		a.publishPlanUpdated(r.Context(), tripID, planID)
	}
	w.WriteHeader(http.StatusNoContent)
}

// ----- assembly helpers -----

func toCreatePartPayload(planType string, p planPartReq) store.CreatePlanPartPayload {
	out := store.CreatePlanPartPayload{
		Seq:               p.Seq,
		StartsAt:          p.StartsAt,
		EndsAt:            p.EndsAt,
		StartTZ:           p.StartTZ,
		EndTZ:             p.EndTZ,
		StartTZSource:     p.StartTZSource,
		EndTZSource:       p.EndTZSource,
		StartLabel:        p.StartLabel,
		StartLat:          p.StartLat,
		StartLon:          p.StartLon,
		StartAddress:      p.StartAddress,
		EndLabel:          p.EndLabel,
		EndLat:            p.EndLat,
		EndLon:            p.EndLon,
		EndAddress:        p.EndAddress,
		StartCoordsPinned: p.StartCoordsPinned,
		EndCoordsPinned:   p.EndCoordsPinned,
		Status:            p.Status,
	}
	if planType == "flight" {
		anchorFlightPart(&out, p)
	}
	switch planType {
	case "flight":
		if p.Flight != nil {
			out.Flight = &store.FlightDetail{
				// Normalise on the way in, so a hand-typed "BA 286" is stored,
				// polled and displayed as the same "BA286" the edit path
				// already produces (issue #118).
				Ident:        flightident.Normalise(p.Flight.Ident),
				ICAO24:       p.Flight.ICAO24,
				Callsign:     strPtrIfSet(p.Flight.Callsign),
				ScheduledOut: defaultTime(p.Flight.ScheduledOut, out.StartsAt),
				ScheduledIn:  defaultTime(p.Flight.ScheduledIn, endOr(out.EndsAt, out.StartsAt)),
				EstimatedOut: p.Flight.EstimatedOut,
				EstimatedIn:  p.Flight.EstimatedIn,
				ActualOut:    p.Flight.ActualOut,
				ActualIn:     p.Flight.ActualIn,
				OriginIATA:   p.Flight.OriginIATA,
				DestIATA:     p.Flight.DestIATA,
				FlightStatus: p.Flight.FlightStatus,
			}
		} else {
			out.Flight = &store.FlightDetail{
				ScheduledOut: out.StartsAt,
				ScheduledIn:  endOr(out.EndsAt, out.StartsAt),
			}
		}
	case "hotel":
		if p.Hotel != nil {
			out.Hotel = &store.HotelDetail{
				PropertyName:     p.Hotel.PropertyName,
				Address:          p.Hotel.Address,
				Phone:            p.Hotel.Phone,
				RoomType:         p.Hotel.RoomType,
				Kind:             p.Hotel.Kind,
				Guests:           p.Hotel.Guests,
				StandardCheckin:  p.Hotel.StandardCheckin,
				StandardCheckout: p.Hotel.StandardCheckout,
			}
		}
	case "train":
		if p.Train != nil {
			out.Train = &store.TrainDetail{
				Operator:  p.Train.Operator,
				ServiceNo: p.Train.ServiceNo,
				Coach:     p.Train.Coach,
				Seat:      p.Train.Seat,
				Class:     p.Train.Class,
				Platform:  p.Train.Platform,
			}
		}
	case "ground":
		if p.Ground != nil {
			out.Ground = &store.GroundDetail{
				Provider: p.Ground.Provider,
				Phone:    p.Ground.Phone,
				Vehicle:  p.Ground.Vehicle,
				Driver:   p.Ground.Driver,
				Pax:      p.Ground.Pax,
			}
		}
	case "dining":
		if p.Dining != nil {
			out.Dining = &store.DiningDetail{
				PartySize:       p.Dining.PartySize,
				ReservationName: p.Dining.ReservationName,
				Phone:           p.Dining.Phone,
			}
		}
	case "excursion":
		if p.Excursion != nil {
			out.Excursion = &store.ExcursionDetail{
				Provider:    p.Excursion.Provider,
				TicketCount: p.Excursion.TicketCount,
			}
		}
	case "ice_cream":
		if p.IceCream != nil {
			out.IceCream = &store.IceCreamDetail{
				Rating:      p.IceCream.Rating,
				WhatOrdered: p.IceCream.WhatOrdered,
			}
		}
	case "meeting":
		if p.Meeting != nil {
			out.Meeting = &store.MeetingDetail{
				Location:  p.Meeting.Location,
				Organiser: p.Meeting.Organiser,
				Platform:  p.Meeting.Platform,
			}
		}
	case "event":
		if p.Event != nil {
			out.Event = &store.EventDetail{
				Performer: p.Event.Performer,
				Category:  p.Event.Category,
				VenueArea: p.Event.VenueArea,
				URL:       p.Event.URL,
			}
		}
	case "vehicle_hire":
		if p.VehicleHire != nil {
			out.VehicleHire = &store.VehicleHireDetail{
				Category:        p.VehicleHire.Category,
				Vehicle:         p.VehicleHire.Vehicle,
				Transmission:    p.VehicleHire.Transmission,
				FuelPolicy:      p.VehicleHire.FuelPolicy,
				Mileage:         p.VehicleHire.Mileage,
				ExcessAmount:    p.VehicleHire.ExcessAmount,
				ExcessCurrency:  p.VehicleHire.ExcessCurrency,
				DepositAmount:   p.VehicleHire.DepositAmount,
				DepositCurrency: p.VehicleHire.DepositCurrency,
			}
		}
	case "parking":
		if p.Parking != nil {
			out.Parking = &store.ParkingDetail{
				CarPark:      p.Parking.CarPark,
				Operator:     p.Parking.Operator,
				Terminal:     p.Parking.Terminal,
				Bay:          p.Parking.Bay,
				EntryCode:    p.Parking.EntryCode,
				Service:      p.Parking.Service,
				Registration: p.Parking.Registration,
			}
		}
	}
	return out
}

// anchorFlightPart anchors a new flight part's floating times in the zones
// of its own airports (timing.AirportZone: the IATA code, else the end's own
// coordinates), confirming them, before the flight_details schedule is seeded
// from them. The poller and alerts read scheduled_out/scheduled_in as true
// instants, so they must not be given wall-clock digits. An end whose airport
// zone is unknown stays floating; its digits still seed the schedule, since
// those columns are NOT NULL and a zero time would read as long departed, and
// the provider's resolve overwrites them with real instants.
func anchorFlightPart(out *store.CreatePlanPartPayload, p planPartReq) {
	var origin, dest string
	if p.Flight != nil {
		origin, dest = p.Flight.OriginIATA, p.Flight.DestIATA
	}
	if at, ok := anchorFlightEnd(out.StartsAt, out.StartTZ, out.StartTZSource, origin, p.StartLat, p.StartLon); ok {
		out.StartsAt, out.StartTZ, out.StartTZSource = at.at, at.tz, string(timing.Confirmed)
	}
	if out.EndsAt == nil {
		return
	}
	if at, ok := anchorFlightEnd(*out.EndsAt, out.EndTZ, out.EndTZSource, dest, p.EndLat, p.EndLon); ok {
		out.EndsAt, out.EndTZ, out.EndTZSource = &at.at, at.tz, string(timing.Confirmed)
	}
}

type anchoredEnd struct {
	at time.Time
	tz string
}

// anchorFlightEnd anchors one floating flight end (no zone, and a blank or
// floating source) in its airport's zone; ok is false when the end is not
// floating or no zone is found.
func anchorFlightEnd(at time.Time, tz, src, iata string, lat, lon *float64) (anchoredEnd, bool) {
	if tz != "" || (src != "" && src != string(timing.Floating)) {
		return anchoredEnd{}, false
	}
	zone, ok := timing.AirportZone(iata, lat, lon)
	if !ok {
		return anchoredEnd{}, false
	}
	anchored, ok := timing.Anchor(at, zone)
	if !ok {
		return anchoredEnd{}, false
	}
	return anchoredEnd{at: anchored, tz: zone}, true
}

func strPtrIfSet(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func defaultTime(t, fallback time.Time) time.Time {
	if t.IsZero() {
		return fallback
	}
	return t
}

func endOr(t *time.Time, fallback time.Time) time.Time {
	if t != nil {
		return *t
	}
	return fallback
}

// planDTO assembles a full PlanDTO: the plan row, its passengers, visibility,
// and every part with its type-specific detail (and smart hotel times).
// viewerID is the requesting user, used to compute alert_opted_in and whether
// the booking details are shown; pass 0 for server-side assembly with no
// viewer (the flag is then false and the booking details are left out).
func (a *API) planDTO(ctx context.Context, planID, viewerID int64) (api.PlanDTO, error) {
	plan, err := a.Store.PlanByID(ctx, planID)
	if err != nil {
		return api.PlanDTO{}, err
	}
	pax, err := a.Store.PassengersByPlan(ctx, []int64{planID})
	if err != nil {
		return api.PlanDTO{}, err
	}
	vis, err := a.Store.PlanVisibilityFor(ctx, planID)
	if err != nil && !errors.Is(err, store.ErrNotFound) {
		return api.PlanDTO{}, err
	}
	parts, err := a.Store.PartsByPlan(ctx, planID)
	if err != nil {
		return api.PlanDTO{}, err
	}
	// Gather flight parts in the trip for hotel smart-times.
	flights, err := a.tripFlightParts(ctx, plan.TripID)
	if err != nil {
		return api.PlanDTO{}, err
	}
	// Batch-load the live position + flown track for this plan's flight parts so
	// the map can draw them (parity with the tracker view).
	flightIDs := make([]int64, 0, len(parts))
	for _, p := range parts {
		if p.Type == "flight" {
			flightIDs = append(flightIDs, p.ID)
		}
	}
	latest, err := a.Store.LatestPartPositions(ctx, flightIDs)
	if err != nil {
		return api.PlanDTO{}, err
	}
	tracks, err := a.Store.PartTracks(ctx, flightIDs, 0)
	if err != nil {
		return api.PlanDTO{}, err
	}
	partDTOs := make([]api.PlanPartDTO, 0, len(parts))
	for _, p := range parts {
		dto, err := a.partDTOWithPositions(ctx, p, flights, latest[p.ID], tracks[p.ID])
		if err != nil {
			return api.PlanDTO{}, err
		}
		partDTOs = append(partDTOs, dto)
	}
	pids := pax[planID]
	// Surface who added the plan + who's on it on each part, so the map view
	// can show it (parity with the tracker).
	userIDs := append([]int64{}, pids...)
	if plan.CreatedBy != nil {
		userIDs = append(userIDs, *plan.CreatedBy)
	}
	people, err := a.Store.UsersByIDs(ctx, userIDs)
	if err != nil {
		return api.PlanDTO{}, err
	}
	var ownerDTO *api.UserDTO
	if plan.CreatedBy != nil {
		if u := people[*plan.CreatedBy]; u != nil {
			d := api.ToUserDTO(u)
			ownerDTO = &d
		}
	}
	paxDTOs := make([]api.UserDTO, 0, len(pids))
	for _, uid := range pids {
		if u := people[uid]; u != nil {
			paxDTOs = append(paxDTOs, api.ToUserDTO(u))
		}
	}
	tripOwners, err := a.Store.TripOwnersByPlan(ctx, []int64{planID})
	if err != nil {
		return api.PlanDTO{}, err
	}
	for i := range partDTOs {
		partDTOs[i].Owner = ownerDTO
		partDTOs[i].TripOwnerID = tripOwners[planID]
		partDTOs[i].SupplierName = plan.SupplierName
		partDTOs[i].Title = plan.Title
		if len(paxDTOs) > 0 {
			partDTOs[i].Passengers = paxDTOs
		}
	}
	x := &store.PlanExtras{
		PassengerIDs: pids,
		Visibility:   vis,
		Reminder:     store.PlanReminder{Override: "inherit", LeadHours: 24},
	}
	if a.Attachments != nil {
		if x.Attachments, err = a.Store.AttachmentsByPlan(ctx, planID); err != nil {
			return api.PlanDTO{}, err
		}
	}
	if viewerID != 0 {
		if x.AlertOptedIn, err = a.Store.PlanAlertOptedIn(ctx, planID, viewerID); err != nil {
			return api.PlanDTO{}, err
		}
		if x.Reminder, err = a.Store.PlanReminderFor(ctx, planID, viewerID); err != nil {
			return api.PlanDTO{}, err
		}
		if x.BookingDetails, err = a.Store.CanSeeBookingDetails(ctx, planID, viewerID); err != nil {
			return api.PlanDTO{}, err
		}
	}
	if x.BookingDetails {
		if x.Links, err = a.Store.LinksByPlan(ctx, planID); err != nil {
			return api.PlanDTO{}, err
		}
	}
	return a.planDTOFrom(plan, x, partDTOs), nil
}

// planDTOFrom renders a plan from its already-loaded surroundings and parts. It
// is the one place booking details are withheld, for the trip pages and the
// data export alike.
func (a *API) planDTOFrom(plan *store.Plan, x *store.PlanExtras, parts []api.PlanPartDTO) api.PlanDTO {
	if parts == nil {
		parts = []api.PlanPartDTO{}
	}
	pids := x.PassengerIDs
	if pids == nil {
		pids = []int64{}
	}
	vis := api.PlanVisibilityDTO{Mode: "everyone", UserIDs: []int64{}}
	if x.Visibility != nil {
		vis.Mode = x.Visibility.Mode
		if x.Visibility.UserIDs != nil {
			vis.UserIDs = x.Visibility.UserIDs
		}
	}
	attachments := make([]api.AttachmentDTO, 0)
	if a.Attachments != nil {
		for _, att := range x.Attachments {
			attachments = append(attachments, api.ToAttachmentDTO(att))
		}
	}
	dto := api.PlanDTO{
		ID:                plan.ID,
		TripID:            plan.TripID,
		Type:              plan.Type,
		Title:             plan.Title,
		Notes:             plan.Notes,
		Source:            plan.Source,
		SupplierName:      plan.SupplierName,
		ContactEmail:      plan.ContactEmail,
		ContactPhone:      plan.ContactPhone,
		Website:           plan.Website,
		CreatedBy:         plan.CreatedBy,
		PassengerIDs:      pids,
		Visibility:        vis,
		AlertOptedIn:      x.AlertOptedIn,
		ReminderOverride:  x.Reminder.Override,
		ReminderLeadHours: x.Reminder.LeadHours,
		ShareAllFriends:   plan.ShareAllFriends,
		Parts:             parts,
		Attachments:       attachments,
		Links:             make([]api.PlanLinkDTO, 0),
		CreatedAt:         plan.CreatedAt,
		UpdatedAt:         plan.UpdatedAt,
	}
	// Booking details stay with the people the booking is for or who manage
	// it; a viewer the plan is only shared with gets it without them (#163).
	// Links are typically the tickets themselves (#109), so they are booking
	// details too and follow the same rule.
	if x.BookingDetails {
		dto.ConfirmationRef, dto.TicketNumber = plan.ConfirmationRef, plan.TicketNumber
		dto.CostAmount, dto.CostCurrency = plan.CostAmount, plan.CostCurrency
		for _, l := range x.Links {
			dto.Links = append(dto.Links, api.ToPlanLinkDTO(l))
		}
	}
	return dto
}

// partDTO assembles a single part DTO, fetching the trip's flight parts for the
// hotel smart-times calc when needed.
func (a *API) partDTO(ctx context.Context, p *store.PlanPart) (api.PlanPartDTO, error) {
	plan, err := a.Store.PlanByID(ctx, p.PlanID)
	if err != nil {
		return api.PlanPartDTO{}, err
	}
	var flights []*store.PlanPart
	if p.Type == "hotel" {
		flights, err = a.tripFlightParts(ctx, plan.TripID)
		if err != nil {
			return api.PlanPartDTO{}, err
		}
	}
	dto, err := a.partDTOWithFlights(ctx, p, flights)
	if err != nil {
		return api.PlanPartDTO{}, err
	}
	// Carry the plan's user-facing name + supplier onto the part so the map
	// marker/list keep their title after a single-part edit round-trips.
	dto.Title = plan.Title
	dto.SupplierName = plan.SupplierName
	return dto, nil
}

// partDTOWithFlights builds a part DTO with the correct satellite loaded and,
// for hotel parts, the §10 smart check-in/out times derived from the supplied
// trip flight parts. No live position/track is attached.
func (a *API) partDTOWithFlights(ctx context.Context, p *store.PlanPart, tripFlights []*store.PlanPart) (api.PlanPartDTO, error) {
	return a.partDTOWithPositions(ctx, p, tripFlights, nil, nil)
}

// partDTOWithPositions is partDTOWithFlights plus an optional latest position +
// flown track for a flight part — so the map can draw the live marker + flown
// polyline. latest/track are ignored for non-flight parts.
func (a *API) partDTOWithPositions(ctx context.Context, p *store.PlanPart, tripFlights []*store.PlanPart, latest *store.Position, track []*store.Position) (api.PlanPartDTO, error) {
	var (
		d   store.PartDetail
		err error
	)
	switch p.Type {
	case "flight":
		d.Flight, err = a.Store.FlightDetailFor(ctx, p.ID)
	case "hotel":
		d.Hotel, err = a.Store.HotelDetailFor(ctx, p.ID)
	case "train":
		d.Train, err = a.Store.TrainDetailFor(ctx, p.ID)
	case "ground":
		d.Ground, err = a.Store.GroundDetailFor(ctx, p.ID)
	case "dining":
		d.Dining, err = a.Store.DiningDetailFor(ctx, p.ID)
	case "excursion":
		d.Excursion, err = a.Store.ExcursionDetailFor(ctx, p.ID)
	case "ice_cream":
		d.IceCream, err = a.Store.IceCreamDetailFor(ctx, p.ID)
	case "meeting":
		d.Meeting, err = a.Store.MeetingDetailFor(ctx, p.ID)
	case "event":
		d.Event, err = a.Store.EventDetailFor(ctx, p.ID)
	case "vehicle_hire":
		d.VehicleHire, err = a.Store.VehicleHireDetailFor(ctx, p.ID)
	case "parking":
		d.Parking, err = a.Store.ParkingDetailFor(ctx, p.ID)
	}
	if err != nil {
		return api.PlanPartDTO{}, err
	}
	return partDTOFromDetail(p, d, tripFlights, latest, track), nil
}

// partDTOFromDetail builds a part's DTO from its already-loaded satellite, so
// a caller holding many parts can load their satellites in one batch.
func partDTOFromDetail(p *store.PlanPart, d store.PartDetail, tripFlights []*store.PlanPart, latest *store.Position, track []*store.Position) api.PlanPartDTO {
	dto := api.ToPlanPartDTO(p, d.Flight, d.Hotel, d.Train, d.Ground, d.Dining, d.Excursion, d.IceCream, d.Meeting, d.Event, d.VehicleHire, d.Parking, latest, track)
	if p.Type == "hotel" && dto.Hotel != nil {
		applyHotelSmartTimes(p, d.Hotel, tripFlights, dto.Hotel)
		// Order the timeline/map by the smart check-in (after the inbound
		// flight's arrival) rather than the raw default check-in, so a hotel
		// doesn't sort ahead of the flight that gets you there.
		if dto.Hotel.CheckinSuggested != nil {
			dto.EffectiveAt = *dto.Hotel.CheckinSuggested
		}
	}
	return dto
}

// applyHotelSmartTimes computes the §10 suggestions and writes them onto the
// hotel detail DTO when a flanking flight exists; otherwise leaves them nil.
func applyHotelSmartTimes(stay *store.PlanPart, detail *store.HotelDetail, tripFlights []*store.PlanPart, out *api.HotelDetailDTO) {
	flanking := flankingFlights(stay, tripFlights)
	res := planops.SuggestHotelTimes(stay, detail, flanking)
	out.CheckinSuggested = res.Checkin
	out.CheckoutSuggested = res.Checkout
}

// flankingFlights finds the inbound (the flight that brought the traveller to
// the stay) and outbound (the one that takes them home) flight parts.
//
// Classification is by calendar day, NOT by the stored check-in/out instant:
// a hotel's stored check-in is often just the property's default (15:00), which
// can be *earlier* than the flight that actually arrives that afternoon. Keying
// off the instant then mistakes the arriving flight for an outbound one and the
// smart-times calc finds no inbound. So: a flight arriving on or before the
// check-in day is an inbound candidate (latest arrival wins); one departing on
// or after the check-out day is an outbound candidate (earliest departure wins).
func flankingFlights(stay *store.PlanPart, flights []*store.PlanPart) planops.HotelTimeFlights {
	var f planops.HotelTimeFlights
	ciDay := dayOf(stay.StartsAt)
	coDay := ciDay
	if stay.EndsAt != nil {
		coDay = dayOf(*stay.EndsAt)
	}
	for _, fl := range flights {
		arrival := inboundArrival(fl)
		if !dayOf(arrival).After(ciDay) {
			if f.Inbound == nil || arrival.After(inboundArrival(f.Inbound)) {
				f.Inbound = fl
			}
		}
		if !dayOf(fl.StartsAt).Before(coDay) {
			if f.Outbound == nil || fl.StartsAt.Before(f.Outbound.StartsAt) {
				f.Outbound = fl
			}
		}
	}
	return f
}

// dayOf truncates an instant to its UTC calendar day, for day-granular
// comparisons that don't depend on the (sometimes defaulted) time of day.
func dayOf(t time.Time) time.Time {
	return t.UTC().Truncate(24 * time.Hour)
}

func inboundArrival(p *store.PlanPart) time.Time {
	if p.EndsAt != nil {
		return *p.EndsAt
	}
	return p.StartsAt
}

// tripFlightParts returns the (non-dismissed) flight parts in a trip, used as
// candidates for the hotel smart-times calc.
func (a *API) tripFlightParts(ctx context.Context, tripID int64) ([]*store.PlanPart, error) {
	plans, err := a.Store.PlansByTrip(ctx, tripID)
	if err != nil {
		return nil, err
	}
	var out []*store.PlanPart
	for _, pl := range plans {
		if pl.Type != "flight" {
			continue
		}
		parts, err := a.Store.PartsByPlan(ctx, pl.ID)
		if err != nil {
			return nil, err
		}
		for _, part := range parts {
			if part.DismissedAt != nil {
				continue
			}
			out = append(out, part)
		}
	}
	return out, nil
}

// visiblePlanDTOs returns the plans in a trip the viewer is allowed to see,
// fully assembled. The §4 predicate is applied per plan.
func (a *API) visiblePlanDTOs(r *http.Request, tripID int64, u *store.User) ([]api.PlanDTO, error) {
	ctx := r.Context()
	plans, err := a.Store.PlansByTrip(ctx, tripID)
	if err != nil {
		return nil, err
	}
	out := make([]api.PlanDTO, 0, len(plans))
	for _, pl := range plans {
		ok, err := a.Store.CanViewPlan(ctx, pl.ID, u.ID, u.IsSuperuser)
		if err != nil {
			return nil, err
		}
		if !ok {
			continue
		}
		dto, err := a.planDTO(ctx, pl.ID, u.ID)
		if err != nil {
			return nil, err
		}
		out = append(out, dto)
	}
	return out, nil
}

// ----- plan authorization -----

// requirePlanEdit gates a plan mutation on editor rights over the plan's trip.
func (a *API) requirePlanEdit(ctx context.Context, planID int64, u *store.User, w http.ResponseWriter) error {
	if u == nil {
		writeError(w, http.StatusUnauthorized, "Unauthorised.")
		return errors.New("unauthorized")
	}
	plan, err := a.Store.PlanByID(ctx, planID)
	if err != nil {
		handleStoreErr(w, err)
		return err
	}
	if u.IsSuperuser {
		return nil
	}
	ok, err := a.Store.CanEditTrip(ctx, plan.TripID, u.ID)
	if err != nil {
		handleStoreErr(w, err)
		return err
	}
	if !ok {
		writeError(w, http.StatusForbidden, "Forbidden.")
		return errors.New("forbidden")
	}
	return nil
}

// requirePartEdit gates a part mutation on editor rights over the owning plan's
// trip.
func (a *API) requirePartEdit(ctx context.Context, partID int64, u *store.User, w http.ResponseWriter) error {
	if u == nil {
		writeError(w, http.StatusUnauthorized, "Unauthorised.")
		return errors.New("unauthorized")
	}
	_, tripID, err := a.Store.PlanIDForPart(ctx, partID)
	if err != nil {
		handleStoreErr(w, err)
		return err
	}
	if u.IsSuperuser {
		return nil
	}
	ok, err := a.Store.CanEditTrip(ctx, tripID, u.ID)
	if err != nil {
		handleStoreErr(w, err)
		return err
	}
	if !ok {
		writeError(w, http.StatusForbidden, "Forbidden.")
		return errors.New("forbidden")
	}
	return nil
}
