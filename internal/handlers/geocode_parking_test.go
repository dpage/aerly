package handlers

import (
	"context"
	"testing"
	"time"

	"github.com/dpage/aerly/internal/store"
)

// parkingWithUnplottedHotel creates a trip whose only geocoded part is a
// week of parking at the home airport, beside a hotel abroad that has no
// coordinates yet. Parking places no one, so none of it may decide the trip's
// country or destination.
func parkingWithUnplottedHotel(t *testing.T, e *testEnv, uid int64, destination string, carPark [2]float64) int64 {
	t.Helper()
	ctx := context.Background()
	trip, err := e.store.CreateTrip(ctx, store.CreateTripPayload{
		Name: "Test parking trip", Destination: destination,
	}, uid)
	if err != nil {
		t.Fatal(err)
	}
	p := func(f float64) *float64 { return &f }
	park := time.Date(2026, 9, 9, 6, 0, 0, 0, time.UTC)
	collect := park.Add(8 * 24 * time.Hour)
	if _, err := e.store.CreatePlan(ctx, store.CreatePlanPayload{
		TripID: trip.ID, Type: "parking", Title: "Test Long Stay",
		Parts: []store.CreatePlanPartPayload{{
			StartsAt: park, EndsAt: &collect,
			StartLabel: "Test Long Stay", StartLat: p(carPark[0]), StartLon: p(carPark[1]),
			Parking:       &store.ParkingDetail{CarPark: "Test Long Stay"},
			StartTZSource: "floating", EndTZSource: "floating",
		}},
	}, uid); err != nil {
		t.Fatal(err)
	}
	checkIn := park.Add(10 * time.Hour)
	checkOut := collect.Add(-10 * time.Hour)
	if _, err := e.store.CreatePlan(ctx, store.CreatePlanPayload{
		TripID: trip.ID, Type: "hotel", Title: "Test Hotel",
		Parts: []store.CreatePlanPartPayload{{
			StartsAt: checkIn, EndsAt: &checkOut, StartLabel: "Test Hotel",
			Hotel:         &store.HotelDetail{PropertyName: "Test Hotel"},
			StartTZSource: "floating", EndTZSource: "floating",
		}},
	}, uid); err != nil {
		t.Fatal(err)
	}
	return trip.ID
}

// TestTripCountryIgnoresParking checks a long stay at the home airport's car
// park doesn't fly the home flag when the hotel abroad isn't plotted yet: the
// country comes from the stated destination instead, and the place sweeps
// don't pick the trip up on the strength of its parking alone.
func TestTripCountryIgnoresParking(t *testing.T) {
	e := setup(t, nil, nil)
	carPark := [2]float64{51.11, -0.11}
	// "fr" answers the forward lookup of the stated destination; the car
	// park's coordinate reverse-geocodes to "gb".
	e.api.Geocoder = fakeGeocoder{
		country: "fr",
		byCoord: map[[2]float64]string{carPark: "gb"},
	}
	ctx := context.Background()
	uid := e.user(t, "testuser", false)
	withDest := parkingWithUnplottedHotel(t, e, uid, "Testville, France", carPark)
	noDest := parkingWithUnplottedHotel(t, e, uid, "", carPark)

	if dwells, err := e.store.TripPartDwells(ctx, withDest); err != nil || len(dwells) != 0 {
		t.Fatalf("dwells = %v, %v; want none, as parking places no one", dwells, err)
	}

	e.api.BackfillTripCountries(ctx)
	got, _ := e.store.TripByID(ctx, withDest)
	if got.CountryCode != "fr" {
		t.Errorf("country = %q, want fr from the destination, not gb from the car park", got.CountryCode)
	}

	reconcile, err := e.store.TripsNeedingPlaceReconcile(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, tr := range reconcile {
		if tr.ID == withDest || tr.ID == noDest {
			t.Errorf("trip %d queued for place reconcile on its parking alone", tr.ID)
		}
	}
	needDest, err := e.store.TripsNeedingDestination(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for _, tr := range needDest {
		if tr.ID == noDest {
			t.Errorf("trip %d queued for a destination on its parking alone", tr.ID)
		}
	}
}
