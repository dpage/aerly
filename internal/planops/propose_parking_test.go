package planops_test

import (
	"testing"

	"github.com/dpage/aerly/internal/planops"
	"github.com/dpage/aerly/internal/store"
)

// TestProposeParkingCarriesDetail checks a parking part keeps its collection
// instant as EndsAt, fills its satellite, and takes the car park's name as
// its place when the extractor gave no label.
func TestProposeParkingCarriesDetail(t *testing.T) {
	got := proposeOne(t, planops.ExtractedPart{
		Type: "parking", Confidence: "high",
		StartDate: "2026-09-09", StartTime: "06:00",
		EndDate: "2026-09-16", EndTime: "21:00",
		ParkingCarPark: "Test Long Stay", Operator: "Test Parking Ltd",
		ParkingTerminal: "T9", ParkingBay: "Zone C", ParkingEntryCode: "0000",
		ParkingService: "Self-park", ParkingRegistration: "TE57 ABC",
	})
	if got.EndsAt == nil || got.EndsAt.Day() != 16 || got.EndsAt.Hour() != 21 {
		t.Fatalf("EndsAt = %v, want 16 Sep 21:00", got.EndsAt)
	}
	if got.StartsAt.Day() != 9 || got.StartsAt.Hour() != 6 {
		t.Fatalf("StartsAt = %v, want 9 Sep 06:00", got.StartsAt)
	}
	want := store.ParkingDetail{
		CarPark: "Test Long Stay", Operator: "Test Parking Ltd", Terminal: "T9",
		Bay: "Zone C", EntryCode: "0000", Service: "Self-park", Registration: "TE57 ABC",
	}
	if got.Parking == nil || *got.Parking != want {
		t.Fatalf("parking = %+v, want %+v", got.Parking, want)
	}
	if got.StartLabel != "Test Long Stay" {
		t.Errorf("StartLabel = %q, want the car park name", got.StartLabel)
	}
}

// TestProposeParkingDefaultsAndKeepsLabel covers a single-day booking with no
// times or end date (a short stay), and a stated label winning over the car
// park name.
func TestProposeParkingDefaultsAndKeepsLabel(t *testing.T) {
	got := proposeOne(t, planops.ExtractedPart{
		Type: "parking", Confidence: "high", StartDate: "2026-09-09",
		StartLabel: "Test Hotel car park", ParkingCarPark: "Car park B",
	})
	if got.EndsAt != nil {
		t.Errorf("EndsAt = %v, want nil with no end date", got.EndsAt)
	}
	if got.StartsAt.Hour() != 9 {
		t.Errorf("StartsAt = %v, want the 09:00 default", got.StartsAt)
	}
	if got.StartLabel != "Test Hotel car park" {
		t.Errorf("StartLabel = %q, want the stated label kept", got.StartLabel)
	}
}

// TestProposeParkingEndTimeWithoutDate checks a collection time with no date
// of its own lands on the entry day instead of being dropped.
func TestProposeParkingEndTimeWithoutDate(t *testing.T) {
	got := proposeOne(t, planops.ExtractedPart{
		Type: "parking", Confidence: "high",
		StartDate: "2026-09-09", StartTime: "08:00", EndTime: "17:30",
	})
	if got.EndsAt == nil || got.EndsAt.Day() != 9 || got.EndsAt.Hour() != 17 || got.EndsAt.Minute() != 30 {
		t.Fatalf("EndsAt = %v, want 9 Sep 17:30", got.EndsAt)
	}
}

// TestProposeParkingDefaultedCollectionBeforeEntry checks the 09:00 default
// never puts collection before entry: an 18:00 entry with a same-day
// collection and no collection time leaves the collection unset.
func TestProposeParkingDefaultedCollectionBeforeEntry(t *testing.T) {
	got := proposeOne(t, planops.ExtractedPart{
		Type: "parking", Confidence: "high",
		StartDate: "2026-09-09", StartTime: "18:00", EndDate: "2026-09-09",
	})
	if got.EndsAt != nil {
		t.Fatalf("EndsAt = %v, want nil rather than an end before the start", got.EndsAt)
	}
	if got.StartsAt.Hour() != 18 {
		t.Errorf("StartsAt = %v, want 18:00 kept", got.StartsAt)
	}
}
