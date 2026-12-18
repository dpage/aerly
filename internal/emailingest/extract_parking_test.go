package emailingest

import (
	"context"
	"testing"
)

func TestExtractPlansParking(t *testing.T) {
	raw := `{"plans":[{"type":"parking","title":"Test Airport Parking",
	  "confirmation_ref":"PK123","supplier_name":"Test Parking Ltd",
	  "parts":[{"type":"parking","confidence":"high",
	    "start_date":"2026-09-09","start_time":"06:00",
	    "end_date":"2026-09-16","end_time":"21:00",
	    "start_label":"Test Long Stay","start_address":"1 Car Park Way, Testport",
	    "parking":{"car_park":"Test Long Stay","operator":"Test Parking Ltd",
	      "terminal":"T9","bay":"Zone C","entry_code":"0000",
	      "service":"meet & greet","registration":"TE57 ABC"}}]}]}`
	x, _ := newExtractor(raw)
	plans, err := x.ExtractPlans(context.Background(), "body", nil)
	if err != nil {
		t.Fatalf("ExtractPlans: %v", err)
	}
	if len(plans) != 1 || len(plans[0].Parts) != 1 {
		t.Fatalf("got %d plans", len(plans))
	}
	p := plans[0].Parts[0]
	if p.Type != "parking" || p.EndDate != "2026-09-16" || p.EndTime != "21:00" {
		t.Fatalf("part = %+v", p)
	}
	if p.ParkingCarPark != "Test Long Stay" || p.Operator != "Test Parking Ltd" ||
		p.ParkingTerminal != "T9" || p.ParkingBay != "Zone C" || p.ParkingEntryCode != "0000" ||
		p.ParkingRegistration != "TE57 ABC" {
		t.Fatalf("parking fields = %+v", p)
	}
	if p.ParkingService != "Meet and greet" {
		t.Errorf("service = %q, want the near miss normalised to Meet and greet", p.ParkingService)
	}
}

func TestParkingService(t *testing.T) {
	cases := map[string]string{
		"Self-park":       "Self-park",
		"self park":       "Self-park",
		"Self parking":    "Self-park",
		"Meet and greet":  "Meet and greet",
		"meet & greet":    "Meet and greet",
		"Valet":           "Valet",
		"valet parking":   "Valet",
		"":                "",
		"park and ride":   "",
		"chauffeur drive": "",
	}
	for in, want := range cases {
		if got := parkingService(in); got != want {
			t.Errorf("parkingService(%q) = %q, want %q", in, got, want)
		}
	}
}
