package emailingest

import (
	"errors"
	"testing"
	"time"

	"github.com/dpage/aerly/internal/planops"
	"github.com/dpage/aerly/internal/store"
)

func TestPlanTypeLabel_AllTypes(t *testing.T) {
	cases := map[string]string{
		"flight":       "Flight",
		"hotel":        "Accommodation",
		"train":        "Train",
		"ground":       "Ground transport",
		"vehicle_hire": "Car hire",
		"parking":      "Parking",
		"dining":       "Dining",
		"excursion":    "Excursion",
		"meeting":      "Meeting",
		"event":        "Event",
		"unknown":      "Booking",
		"":             "Booking",
	}
	for in, want := range cases {
		if got := planTypeLabel(in); got != want {
			t.Errorf("planTypeLabel(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestPlanLabel_TitleThenTypeFallback(t *testing.T) {
	withTitle := planops.ProposedPlan{Type: "hotel", Title: "  The Plaza  "}
	if got := planLabel(withTitle); got != "The Plaza" {
		t.Errorf("planLabel = %q, want The Plaza", got)
	}
	noTitle := planops.ProposedPlan{Type: "hotel"}
	if got := planLabel(noTitle); got != "Accommodation" {
		t.Errorf("planLabel fallback = %q, want Accommodation", got)
	}
}

func TestPlanDetail_WithAndWithoutDate(t *testing.T) {
	start := time.Date(2026, 6, 12, 9, 0, 0, 0, time.UTC)
	withDate := planops.ProposedPlan{
		Type:  "hotel",
		Parts: []planops.ProposedPart{{Type: "hotel", StartsAt: start}},
	}
	got := planDetail(withDate)
	if got != "Accommodation · 12 Jun 2026" {
		t.Errorf("planDetail = %q, want %q", got, "Accommodation · 12 Jun 2026")
	}
	noDate := planops.ProposedPlan{Type: "dining"}
	if got := planDetail(noDate); got != "Dining" {
		t.Errorf("planDetail (no date) = %q, want Dining", got)
	}
}

func TestPlanReplyFailure_Flight(t *testing.T) {
	p := planops.ProposedPlan{
		Type: "flight",
		Parts: []planops.ProposedPart{{Type: "flight", Flight: &store.FlightDetail{
			Ident:        "BA171",
			ScheduledOut: time.Date(2026, 7, 20, 15, 40, 0, 0, time.UTC),
		}}},
	}
	f := planReplyFailures(p, errors.New("upstream down"))[0]
	if f.Label != "BA171" {
		t.Errorf("label = %q, want BA171", f.Label)
	}
	if f.Detail != "2026-07-20" {
		t.Errorf("detail = %q, want 2026-07-20", f.Detail)
	}
	if f.Reason == "" {
		t.Error("reason should be populated")
	}
}

func TestPlanReplyFailure_NonFlight(t *testing.T) {
	start := time.Date(2026, 6, 12, 9, 0, 0, 0, time.UTC)
	p := planops.ProposedPlan{
		Type:  "hotel",
		Title: "The Plaza",
		Parts: []planops.ProposedPart{{Type: "hotel", StartsAt: start}},
	}
	f := planReplyFailures(p, errors.New("commit failed"))[0]
	if f.Label != "The Plaza" {
		t.Errorf("label = %q, want The Plaza", f.Label)
	}
	if f.Detail != "Accommodation · 12 Jun 2026" {
		t.Errorf("detail = %q", f.Detail)
	}
}

func TestPlanReplyItem_NonFlight(t *testing.T) {
	start := time.Date(2026, 6, 12, 9, 0, 0, 0, time.UTC)
	p := planops.ProposedPlan{
		Type:  "hotel",
		Title: "The Plaza",
		Parts: []planops.ProposedPart{{Type: "hotel", StartsAt: start}},
	}
	item := planReplyItems(p)[0]
	if item.Label != "The Plaza" || item.Detail != "Accommodation · 12 Jun 2026" {
		t.Errorf("item = %+v", item)
	}
	if item.ManualNote {
		t.Error("non-flight item should not carry a manual note")
	}
}

// TestToConfirmInputCarriesZoneSources: what each proposed time means survives
// into the confirm payload, so a floating LLM time is not stored as unknown.
func TestToConfirmInputCarriesZoneSources(t *testing.T) {
	end := time.Date(2026, 7, 3, 11, 0, 0, 0, time.UTC)
	in := toConfirmInput(planops.ProposedPlan{Type: "hotel", Parts: []planops.ProposedPart{{
		Type: "hotel", StartsAt: time.Date(2026, 7, 1, 15, 0, 0, 0, time.UTC), EndsAt: &end,
		StartTZSource: "floating", EndTZSource: "unknown",
	}}})
	if p := in.Parts[0]; p.StartTZSource != "floating" || p.EndTZSource != "unknown" {
		t.Errorf("sources = %q/%q, want floating/unknown", p.StartTZSource, p.EndTZSource)
	}
}
