package api

import "time"

// ExportFormatVersion is the version of the DataExportDTO layout. Raise it when
// a field is removed or changes meaning; adding a field needs no new version.
const ExportFormatVersion = 1

// DataExportDTO is GET /api/me/export: the viewer's trips with their plans and
// parts, in the same shapes the rest of the API uses (issue #203).
type DataExportDTO struct {
	FormatVersion int              `json:"format_version"`
	ExportedAt    time.Time        `json:"exported_at"`
	Filters       ExportFiltersDTO `json:"filters"`
	// User is the viewer's own profile.
	User UserDTO `json:"user"`
	// People names every other user id that appears in the trips.
	People []ExportPersonDTO `json:"people"`
	Trips  []ExportTripDTO   `json:"trips"`
}

// ExportFiltersDTO records what the export was asked for, in the form the query
// string takes, so a file on its own says what it leaves out.
type ExportFiltersDTO struct {
	// From and To are inclusive YYYY-MM-DD dates, omitted when open-ended.
	From string `json:"from,omitempty"`
	To   string `json:"to,omitempty"`
	// Owner is ["all"], or any of "me" and friends' user ids.
	Owner []string `json:"owner"`
	// Share is any of "editor", "viewer" and "passenger", omitted when trips
	// owned by other people were not filtered by how they are shared.
	Share []string `json:"share,omitempty"`
}

// ExportPersonDTO is just enough to tell who a user id is.
type ExportPersonDTO struct {
	ID       int64  `json:"id"`
	Username string `json:"username"`
	Name     string `json:"name"`
}

// ExportTripDTO is a trip with the plans on it the viewer may see.
type ExportTripDTO struct {
	TripDTO
	Plans []PlanDTO `json:"plans"`
}
