package handlers

import (
	"net/http"

	"github.com/dpage/aerly/internal/api"
	"github.com/dpage/aerly/internal/auth"
	"github.com/dpage/aerly/internal/store"
	"github.com/dpage/aerly/internal/timing"
)

func (a *API) getMe(w http.ResponseWriter, r *http.Request) {
	u := auth.UserFrom(r.Context())
	writeJSON(w, http.StatusOK, api.ToSelfUserDTO(u))
}

type updateMeReq struct {
	// HomeAddress is a self-editable profile field. Pointer so an absent field
	// leaves it unchanged; send "" to clear it.
	HomeAddress *string `json:"home_address"`
	// PaperSize is the PDF-itinerary page-size preference. Pointer so an absent
	// field leaves it unchanged; only "a4"/"letter" are accepted.
	PaperSize *string `json:"paper_size"`
	// HideExplore / HideMaps are the feature-hiding preferences. Pointer so an
	// absent field leaves it unchanged.
	HideExplore *bool `json:"hide_explore"`
	HideMaps    *bool `json:"hide_maps"`
	// HomeCoords pins the user's exact home location. Absent (nil) leaves the
	// pin unchanged; present with both lat/lon sets it; present with null lat/lon
	// clears it. Both coordinates must be supplied together to pin.
	HomeCoords *homeCoordsReq `json:"home_coords"`
	// HomeTZ is the user's home IANA zone. Absent leaves it unchanged; "" clears it.
	HomeTZ *string `json:"home_tz"`
	// RideServices replaces the user's opted-in ride-hailing services. Absent
	// leaves it unchanged; [] clears it. Only keys in rideServiceKeys are
	// accepted.
	RideServices *[]string `json:"ride_services"`
	// HiddenMapServices replaces the maps apps the user has turned off. Absent
	// leaves it unchanged; [] shows them all. Only keys in mapServiceKeys are
	// accepted.
	HiddenMapServices *[]string `json:"hidden_map_services"`
}

type homeCoordsReq struct {
	Lat *float64 `json:"lat"`
	Lon *float64 `json:"lon"`
}

func (a *API) updateMe(w http.ResponseWriter, r *http.Request) {
	me := auth.UserFrom(r.Context())
	var in updateMeReq
	if err := decode(r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if in.PaperSize != nil && *in.PaperSize != "a4" && *in.PaperSize != "letter" {
		writeError(w, http.StatusBadRequest, "Paper size must be \"a4\" or \"letter\".")
		return
	}
	rideServices, ok := normaliseServices(in.RideServices, rideServiceKeys)
	if !ok {
		writeError(w, http.StatusBadRequest, "Unknown ride service.")
		return
	}
	hiddenMaps, ok := normaliseServices(in.HiddenMapServices, mapServiceKeys)
	if !ok {
		writeError(w, http.StatusBadRequest, "Unknown maps app.")
		return
	}
	if in.HomeTZ != nil && *in.HomeTZ != "" && !timing.ValidZone(*in.HomeTZ) {
		writeError(w, http.StatusBadRequest, "Home time zone is not a recognised time zone.")
		return
	}
	var homeLat, homeLon *float64
	if in.HomeCoords != nil {
		homeLat, homeLon = in.HomeCoords.Lat, in.HomeCoords.Lon
		// Pin both or clear both — a lone coordinate is meaningless.
		if (homeLat == nil) != (homeLon == nil) {
			writeError(w, http.StatusBadRequest, "Home coordinates need both a latitude and a longitude.")
			return
		}
		if homeLat != nil && (*homeLat < -90 || *homeLat > 90 || *homeLon < -180 || *homeLon > 180) {
			writeError(w, http.StatusBadRequest, "Home coordinates are out of range.")
			return
		}
	}
	u, err := a.Store.UpdateUser(r.Context(), me.ID, store.UpdateUserPayload{
		HomeAddress:       in.HomeAddress,
		PaperSize:         in.PaperSize,
		HideExplore:       in.HideExplore,
		HideMaps:          in.HideMaps,
		SetHome:           in.HomeCoords != nil,
		HomeLat:           homeLat,
		HomeLon:           homeLon,
		HomeTZ:            in.HomeTZ,
		RideServices:      rideServices,
		HiddenMapServices: hiddenMaps,
	})
	if err != nil {
		handleStoreErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, api.ToSelfUserDTO(u))
}

// rideServiceKeys are the ride-hailing services the web client can build a
// Directions link for. It must match RIDE_SERVICES in web/src/lib/directions.ts.
var rideServiceKeys = map[string]bool{"uber": true, "lyft": true}

// mapServiceKeys are the maps apps the Directions menu offers. It must match
// MAPS_PROVIDERS in web/src/lib/directions.ts.
var mapServiceKeys = map[string]bool{"apple": true, "google": true, "waze": true}

// normaliseServices validates a requested service list against keys and drops
// duplicates, keeping the order given. A nil input (field absent) returns nil
// so the stored list is left unchanged; an empty list returns an empty,
// non-nil slice so it is cleared. ok is false when a key is unknown.
func normaliseServices(in *[]string, keys map[string]bool) ([]string, bool) {
	if in == nil {
		return nil, true
	}
	out := []string{}
	seen := map[string]bool{}
	for _, k := range *in {
		if !keys[k] {
			return nil, false
		}
		if !seen[k] {
			seen[k] = true
			out = append(out, k)
		}
	}
	return out, true
}
