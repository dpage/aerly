package handlers

import (
	"net/http"

	"github.com/dpage/aerly/internal/auth"
)

// No checked bags (issue #180): the requesting user's own per-trip flag that
// stops baggage belt alerts reaching them. Read back via the trip DTO.

func (a *API) setTripNoCheckedBags(w http.ResponseWriter, r *http.Request) {
	me := auth.UserFrom(r.Context())
	tripID, err := pathID(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "Invalid trip ID.")
		return
	}
	ok, err := a.canViewTrip(r.Context(), tripID, me)
	if err != nil {
		handleStoreErr(w, err)
		return
	}
	if !ok {
		writeError(w, http.StatusNotFound, "Not found.")
		return
	}
	if err := a.Store.SetTripNoCheckedBags(r.Context(), tripID, me.ID); err != nil {
		handleStoreErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) clearTripNoCheckedBags(w http.ResponseWriter, r *http.Request) {
	me := auth.UserFrom(r.Context())
	tripID, err := pathID(r, "id")
	if err != nil {
		writeError(w, http.StatusBadRequest, "Invalid trip ID.")
		return
	}
	if err := a.Store.ClearTripNoCheckedBags(r.Context(), tripID, me.ID); err != nil {
		handleStoreErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
