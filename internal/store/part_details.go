package store

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// PartDetail holds whichever type satellite a part has; every other field is
// nil, as is the matching one when the part has no satellite row.
type PartDetail struct {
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

// PartDetailsFor loads the type satellites of many parts at once, in one
// query per type present rather than one per part, keyed by part id. A part
// without a satellite row is left out of the map.
func (s *Store) PartDetailsFor(ctx context.Context, parts []*PlanPart) (map[int64]PartDetail, error) {
	byType := map[string][]int64{}
	for _, p := range parts {
		byType[p.Type] = append(byType[p.Type], p.ID)
	}
	out := make(map[int64]PartDetail, len(parts))
	loads := []struct {
		typ  string
		load func([]int64) error
	}{
		{"flight", func(ids []int64) error {
			return loadDetails(ctx, s, flightDetailCols, "flight_details", ids, scanFlightDetail,
				func(d *FlightDetail) { e := out[d.PlanPartID]; e.Flight = d; out[d.PlanPartID] = e })
		}},
		{"hotel", func(ids []int64) error {
			return loadDetails(ctx, s, hotelDetailCols, "hotel_details", ids, scanHotelDetail,
				func(d *HotelDetail) { e := out[d.PlanPartID]; e.Hotel = d; out[d.PlanPartID] = e })
		}},
		{"train", func(ids []int64) error {
			return loadDetails(ctx, s, trainDetailCols, "train_details", ids, scanTrainDetail,
				func(d *TrainDetail) { e := out[d.PlanPartID]; e.Train = d; out[d.PlanPartID] = e })
		}},
		{"ground", func(ids []int64) error {
			return loadDetails(ctx, s, groundDetailCols, "ground_details", ids, scanGroundDetail,
				func(d *GroundDetail) { e := out[d.PlanPartID]; e.Ground = d; out[d.PlanPartID] = e })
		}},
		{"dining", func(ids []int64) error {
			return loadDetails(ctx, s, diningDetailCols, "dining_details", ids, scanDiningDetail,
				func(d *DiningDetail) { e := out[d.PlanPartID]; e.Dining = d; out[d.PlanPartID] = e })
		}},
		{"excursion", func(ids []int64) error {
			return loadDetails(ctx, s, excursionDetailCols, "excursion_details", ids, scanExcursionDetail,
				func(d *ExcursionDetail) { e := out[d.PlanPartID]; e.Excursion = d; out[d.PlanPartID] = e })
		}},
		{"ice_cream", func(ids []int64) error {
			return loadDetails(ctx, s, iceCreamDetailCols, "ice_cream_details", ids, scanIceCreamDetail,
				func(d *IceCreamDetail) { e := out[d.PlanPartID]; e.IceCream = d; out[d.PlanPartID] = e })
		}},
		{"meeting", func(ids []int64) error {
			return loadDetails(ctx, s, meetingDetailCols, "meeting_details", ids, scanMeetingDetail,
				func(d *MeetingDetail) { e := out[d.PlanPartID]; e.Meeting = d; out[d.PlanPartID] = e })
		}},
		{"event", func(ids []int64) error {
			return loadDetails(ctx, s, eventDetailCols, "event_details", ids, scanEventDetail,
				func(d *EventDetail) { e := out[d.PlanPartID]; e.Event = d; out[d.PlanPartID] = e })
		}},
		{"vehicle_hire", func(ids []int64) error {
			return loadDetails(ctx, s, vehicleHireDetailCols, "vehicle_hire_details", ids, scanVehicleHireDetail,
				func(d *VehicleHireDetail) { e := out[d.PlanPartID]; e.VehicleHire = d; out[d.PlanPartID] = e })
		}},
		{"parking", func(ids []int64) error {
			return loadDetails(ctx, s, parkingDetailCols, "parking_details", ids, scanParkingDetail,
				func(d *ParkingDetail) { e := out[d.PlanPartID]; e.Parking = d; out[d.PlanPartID] = e })
		}},
	}
	for _, l := range loads {
		if ids := byType[l.typ]; len(ids) > 0 {
			if err := l.load(ids); err != nil {
				return nil, err
			}
		}
	}
	return out, nil
}

// loadDetails reads one satellite table's rows for the given parts and hands
// each to put. The table and column list are constants, never user input.
func loadDetails[T any](ctx context.Context, s *Store, cols, table string, ids []int64,
	scan func(pgx.Row, *T) error, put func(*T)) error {
	rows, err := s.pool.Query(ctx,
		`SELECT `+cols+` FROM `+table+` WHERE plan_part_id = ANY($1)`, ids)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		d := new(T)
		if err := scan(rows, d); err != nil {
			return err
		}
		put(d)
	}
	return rows.Err()
}
