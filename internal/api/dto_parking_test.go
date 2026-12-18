package api_test

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/dpage/aerly/internal/api"
	"github.com/dpage/aerly/internal/store"
)

func TestToPlanPartDTOProjectsParking(t *testing.T) {
	part := &store.PlanPart{ID: 7, StartsAt: time.Date(2026, 9, 9, 6, 0, 0, 0, time.UTC)}
	dto := api.ToPlanPartDTO(part, nil, nil, nil, nil, nil, nil, nil, nil, nil, nil,
		&store.ParkingDetail{
			CarPark: "Test Long Stay", Operator: "Test Parking Ltd", Terminal: "T9",
			Bay: "Level 2", EntryCode: "0000", Service: "Valet", Registration: "TE57 ABC",
		}, nil, nil)
	want := api.ParkingDetailDTO{
		CarPark: "Test Long Stay", Operator: "Test Parking Ltd", Terminal: "T9",
		Bay: "Level 2", EntryCode: "0000", Service: "Valet", Registration: "TE57 ABC",
	}
	if dto.Parking == nil || *dto.Parking != want {
		t.Fatalf("parking = %+v, want %+v", dto.Parking, want)
	}
}

func TestParkingDTOJSONFieldNames(t *testing.T) {
	b, err := json.Marshal(api.PlanPartDTO{Parking: &api.ParkingDetailDTO{}})
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	for _, key := range []string{`"parking"`, `"car_park"`, `"operator"`, `"terminal"`,
		`"bay"`, `"entry_code"`, `"service"`, `"registration"`} {
		if !strings.Contains(string(b), key) {
			t.Errorf("JSON is missing %s: %s", key, b)
		}
	}
}
