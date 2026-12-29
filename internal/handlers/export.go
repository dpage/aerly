package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/dpage/aerly/internal/api"
	"github.com/dpage/aerly/internal/auth"
	"github.com/dpage/aerly/internal/store"
)

// The ways a trip owned by someone else can be shared, as the Share trip dialog
// names them.
const (
	shareEditor    = "editor"
	shareViewer    = "viewer"
	sharePassenger = "passenger"
)

// exportFilter is a parsed GET /api/me/export query. Every part of it only
// narrows the trips the viewer can already see.
type exportFilter struct {
	from, to  *time.Time
	allOwners bool
	// owners holds the chosen owners' ids when allOwners is false.
	owners map[int64]bool
	// shares is empty when trips owned by others are not filtered by share type.
	shares map[string]bool
}

// parseExportFilter reads the export's query string. It is strict, down to
// unknown and empty parameters: an ignored typo would silently export more or
// less than was asked for. The errors are written for the user to read.
func parseExportFilter(rawQuery string, viewerID int64) (exportFilter, error) {
	f := exportFilter{owners: map[int64]bool{}, shares: map[string]bool{}}
	q, err := url.ParseQuery(rawQuery)
	if err != nil {
		return f, errors.New("Invalid query string.")
	}
	for name, vals := range q {
		list := strings.Split(strings.Join(vals, ","), ",")
		for _, v := range list {
			switch name {
			case "from", "to":
				d, err := time.Parse(time.DateOnly, v)
				if err != nil || len(list) > 1 {
					return f, fmt.Errorf("Invalid %s: use one date, as YYYY-MM-DD.", name)
				}
				if name == "from" {
					f.from = &d
				} else {
					f.to = &d
				}
			case "owner":
				switch id, err := strconv.ParseInt(v, 10, 64); {
				case v == "all":
					f.allOwners = true
				case v == "me":
					f.owners[viewerID] = true
				case err == nil && id > 0:
					f.owners[id] = true
				default:
					return f, errors.New("Invalid owner: use me, all or user IDs.")
				}
			case "share":
				if v != shareEditor && v != shareViewer && v != sharePassenger {
					return f, errors.New("Invalid share: use editor, viewer or passenger.")
				}
				f.shares[v] = true
			default:
				return f, errors.New("Unknown filter: use from, to, owner or share.")
			}
		}
	}
	if f.from != nil && f.to != nil && f.to.Before(*f.from) {
		return f, errors.New("The end of the date range is before its start.")
	}
	if f.allOwners && len(f.owners) > 0 {
		return f, errors.New("Invalid owner: all can't be combined with other owners.")
	}
	if !f.allOwners && len(f.owners) == 0 {
		f.owners[viewerID] = true
	}
	if len(f.shares) > 0 && !f.allOwners && len(f.owners) == 1 && f.owners[viewerID] {
		return f, errors.New("The share filter only applies to trips owned by other people: choose an owner too.")
	}
	return f, nil
}

// wants reports whether a trip passes the owner and date filters, which need
// nothing but its row.
func (f exportFilter) wants(t *store.Trip) bool {
	owned := f.allOwners || (t.CreatedBy != nil && f.owners[*t.CreatedBy])
	return owned && api.TripOverlaps(t, f.from, f.to)
}

// wantsShare reports whether a trip passes the share filter. The viewer's own
// trips aren't shared with them, so they always do. The types are the ones the
// viewer sees in the app: an editor or a passenger is counted as such, and as
// both when they are both, whilst a viewer is someone who is neither. Every
// passenger is made a viewer of the trip too, so counting them as viewers would
// leave no way to ask for the trips the user is not travelling on. Someone who
// was only given some of the plans has no role on the trip and is a viewer, or
// a passenger if they are on one of those plans.
//
// A trip shared with all friends has no member row for each of them, so its role
// for all friends counts for anyone without a row of their own. x.Role is not
// used because it leaves that out: it is what the viewer may do, as on the trip
// page, and editing takes a row.
func (f exportFilter) wantsShare(t *store.Trip, x *store.TripExtras, viewerID int64) bool {
	if len(f.shares) == 0 || (t.CreatedBy != nil && *t.CreatedBy == viewerID) {
		return true
	}
	role := t.ShareAllFriendsRole
	for _, m := range x.Members {
		if m.UserID == viewerID {
			role = m.Role
		}
	}
	editor := role == "editor" || role == "owner"
	return editor && f.shares[shareEditor] ||
		x.IsPassenger && f.shares[sharePassenger] ||
		!editor && !x.IsPassenger && f.shares[shareViewer]
}

// dto records the filter in the export, in a stable order.
func (f exportFilter) dto(viewerID int64) api.ExportFiltersDTO {
	out := api.ExportFiltersDTO{Owner: []string{}}
	if f.from != nil {
		out.From = f.from.Format(time.DateOnly)
	}
	if f.to != nil {
		out.To = f.to.Format(time.DateOnly)
	}
	if f.allOwners {
		out.Owner = []string{"all"}
	}
	if f.owners[viewerID] {
		out.Owner = append(out.Owner, "me")
	}
	for _, id := range sortedKeys(f.owners) {
		if id != viewerID {
			out.Owner = append(out.Owner, strconv.FormatInt(id, 10))
		}
	}
	for _, s := range []string{shareEditor, shareViewer, sharePassenger} {
		if f.shares[s] {
			out.Share = append(out.Share, s)
		}
	}
	return out
}

func sortedKeys(m map[int64]bool) []int64 {
	out := make([]int64, 0, len(m))
	for id := range m {
		out = append(out, id)
	}
	slices.Sort(out)
	return out
}

// exportMyData backs GET /api/me/export: the viewer's trips, with the plans and
// parts they may see, as one JSON file (issue #203). Trips come from the same
// query as the trip list and plans pass the same visibility and booking detail
// rules as the trip page. Calendar feed addresses, tokens and the like are not
// in any of the shapes used here, and must not be added.
func (a *API) exportMyData(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	u := auth.UserFrom(ctx)
	f, err := parseExportFilter(r.URL.RawQuery, u.ID)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	out, err := a.dataExport(ctx, f, u)
	if errors.Is(err, errUnknownOwner) {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err != nil {
		handleStoreErr(w, err)
		return
	}
	w.Header().Set("Content-Disposition",
		`attachment; filename="aerly-export-`+out.ExportedAt.Format(time.DateOnly)+`.json"`)
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	// Indented, unlike the rest of the API: people open this one.
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	_ = enc.Encode(out)
}

// errUnknownOwner is the same whether or not the user exists.
var errUnknownOwner = errors.New("Owner must be you or one of your friends.")

// checkOwners returns errUnknownOwner unless every chosen owner is the viewer or
// an accepted friend. Only friends' trips are ever visible, so any other id is a
// mistake, and reporting it beats handing over a file without the trips asked
// for. A friend who has shared nothing is fine: that is just an empty export.
func (a *API) checkOwners(ctx context.Context, f exportFilter, viewerID int64) error {
	unknown := maps.Clone(f.owners)
	delete(unknown, viewerID)
	if len(unknown) == 0 {
		return nil
	}
	friendships, err := a.Store.ListFriendships(ctx, viewerID)
	if err != nil {
		return err
	}
	for _, fr := range friendships {
		if fr.Status == "accepted" {
			delete(unknown, fr.UserLow)
			delete(unknown, fr.UserHigh)
		}
	}
	if len(unknown) > 0 {
		return errUnknownOwner
	}
	return nil
}

// dataExport assembles the export with a fixed number of queries, however many
// trips there are.
func (a *API) dataExport(ctx context.Context, f exportFilter, u *store.User) (*api.DataExportDTO, error) {
	if err := a.checkOwners(ctx, f, u.ID); err != nil {
		return nil, err
	}
	visible, err := a.Store.ListTrips(ctx, u.ID)
	if err != nil {
		return nil, err
	}
	var trips []*store.Trip
	var tripIDs []int64
	for _, t := range visible {
		if f.wants(t) {
			trips = append(trips, t)
			tripIDs = append(tripIDs, t.ID)
		}
	}
	tripExtras, err := a.Store.TripExtrasFor(ctx, tripIDs, u.ID)
	if err != nil {
		return nil, err
	}

	out := &api.DataExportDTO{
		FormatVersion: api.ExportFormatVersion,
		ExportedAt:    time.Now().UTC(),
		Filters:       f.dto(u.ID),
		User:          api.ToSelfUserDTO(u),
		People:        []api.ExportPersonDTO{},
		Trips:         make([]api.ExportTripDTO, 0, len(trips)),
	}
	tripIDs = tripIDs[:0]
	index := map[int64]int{}
	for _, t := range trips {
		x := tripExtras[t.ID]
		// A trip deleted since it was listed has no extras.
		if x == nil || !f.wantsShare(t, x, u.ID) {
			continue
		}
		index[t.ID] = len(out.Trips)
		tripIDs = append(tripIDs, t.ID)
		out.Trips = append(out.Trips, api.ExportTripDTO{TripDTO: tripDTOFrom(t, x), Plans: []api.PlanDTO{}})
	}

	plans, err := a.exportPlans(ctx, tripIDs, u.ID)
	if err != nil {
		return nil, err
	}
	for _, p := range plans {
		t := &out.Trips[index[p.TripID]]
		t.Plans = append(t.Plans, p)
	}
	out.People, err = a.exportPeople(ctx, out.Trips, u.ID)
	return out, err
}

// exportPlans returns the plans on the given trips that the viewer may see,
// with their parts. Flight positions, and the copies of the owner, passengers,
// title and supplier that a part otherwise carries for the map, are left off:
// the first are tracking data that would dwarf the rest, and the others are
// already on the plan.
func (a *API) exportPlans(ctx context.Context, tripIDs []int64, viewerID int64) ([]api.PlanDTO, error) {
	plans, err := a.Store.VisiblePlansByTrips(ctx, tripIDs, viewerID)
	if err != nil {
		return nil, err
	}
	planIDs := make([]int64, 0, len(plans))
	for _, p := range plans {
		planIDs = append(planIDs, p.ID)
	}
	extras, err := a.Store.PlanExtrasFor(ctx, planIDs, viewerID)
	if err != nil {
		return nil, err
	}
	parts, err := a.Store.PartsByPlans(ctx, planIDs)
	if err != nil {
		return nil, err
	}
	details, err := a.Store.PartDetailsFor(ctx, parts)
	if err != nil {
		return nil, err
	}
	partDTOs := map[int64][]api.PlanPartDTO{}
	for _, p := range parts {
		// No trip flights are passed, so a hotel keeps its stated check-in and
		// check-out without the times suggested around a flight, which are
		// worked out for display rather than stored.
		partDTOs[p.PlanID] = append(partDTOs[p.PlanID], partDTOFromDetail(p, details[p.ID], nil, nil, nil))
	}
	out := make([]api.PlanDTO, 0, len(plans))
	for _, p := range plans {
		// A plan deleted since it was listed has no extras.
		if x := extras[p.ID]; x != nil {
			out = append(out, a.planDTOFrom(p, x, partDTOs[p.ID]))
		}
	}
	return out, nil
}

// exportPeople names every user mentioned by id in the trips, bar the viewer.
func (a *API) exportPeople(ctx context.Context, trips []api.ExportTripDTO, viewerID int64) ([]api.ExportPersonDTO, error) {
	ids := map[int64]bool{}
	add := func(p *int64) {
		if p != nil {
			ids[*p] = true
		}
	}
	addAll := func(list []int64) {
		for _, id := range list {
			ids[id] = true
		}
	}
	for _, t := range trips {
		add(t.CreatedBy)
		addAll(t.PassengerIDs)
		for _, m := range t.Members {
			ids[m.UserID] = true
		}
		for _, p := range t.Plans {
			add(p.CreatedBy)
			addAll(p.PassengerIDs)
			addAll(p.Visibility.UserIDs)
			for _, at := range p.Attachments {
				add(at.UploadedBy)
			}
		}
	}
	delete(ids, viewerID)
	sorted := sortedKeys(ids)
	users, err := a.Store.UsersByIDs(ctx, sorted)
	if err != nil {
		return nil, err
	}
	out := make([]api.ExportPersonDTO, 0, len(sorted))
	for _, id := range sorted {
		if p := users[id]; p != nil {
			out = append(out, api.ExportPersonDTO{ID: p.ID, Username: p.Username, Name: p.Name})
		}
	}
	return out, nil
}
