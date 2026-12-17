package emailingest_test

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/dpage/aerly/internal/emailingest"
	"github.com/dpage/aerly/internal/geocode"
	"github.com/dpage/aerly/internal/planops"
	"github.com/dpage/aerly/internal/providers"
	"github.com/dpage/aerly/internal/sse"
	"github.com/dpage/aerly/internal/store"
	"github.com/dpage/aerly/internal/testsupport"
)

// fakeGeocoder resolves every address to a fixed coordinate.
type fakeGeocoder struct{ lat, lon float64 }

// Candidates answers with a single confident candidate at the fixed coordinate,
// so a permissive Resolver (see geoResolver) accepts it exactly as the old
// direct Geocode call did.
func (f fakeGeocoder) Candidates(context.Context, geocode.Query) ([]geocode.Candidate, error) {
	return []geocode.Candidate{{Lat: f.lat, Lon: f.lon, Confidence: 1}}, nil
}

// geoResolver wraps a Geocoder in a Resolver with a permissive confidence
// policy, so these tests can drive geocode.PlanParts's Resolver-shaped
// dependency without caring about the confidence/margin thresholds themselves.
func geoResolver(g geocode.Geocoder) *geocode.Resolver {
	return &geocode.Resolver{Geo: g, MinConfidence: 0.5, Margin: 0.15}
}

func (f fakeGeocoder) Geocode(context.Context, string, string) (float64, float64, bool, error) {
	return f.lat, f.lon, true, nil
}

func (f fakeGeocoder) GeocodeCountry(context.Context, string) (string, bool, error) {
	return "", false, nil
}

func (f fakeGeocoder) ReversePlace(context.Context, float64, float64) (string, string, bool, error) {
	return "", "", false, nil
}

func (f fakeGeocoder) ReverseCountry(context.Context, float64, float64) (string, bool, error) {
	return "", false, nil
}

// fakeLLM returns a fixed JSON response and records the docs it received.
type fakeLLM struct {
	resp    string
	err     error
	gotDocs int
}

func (f *fakeLLM) Complete(ctx context.Context, prompt string, docs []emailingest.Document) (string, error) {
	f.gotDocs = len(docs)
	return f.resp, f.err
}

type fakeResolver struct {
	err error
}

func (f fakeResolver) Resolve(ctx context.Context, ident string, date time.Time) (*providers.ResolvedFlight, error) {
	if f.err != nil {
		return nil, f.err
	}
	return &providers.ResolvedFlight{
		Ident:        ident,
		ScheduledOut: date.Add(9 * time.Hour),
		ScheduledIn:  date.Add(13 * time.Hour),
		OriginIATA:   "IST",
		DestIATA:     "LHR",
	}, nil
}

// buildTestSendmail compiles a stub binary that writes stdin to $SENDMAIL_OUT.
// Cached in a sub-test temp dir, returned as the absolute path.
func buildTestSendmail(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	src := filepath.Join(dir, "sendmail.go")
	out := filepath.Join(dir, "sendmail")
	code := `package main
import ("io"; "os")
func main() {
	out := os.Getenv("SENDMAIL_OUT")
	if out == "" { io.Copy(io.Discard, os.Stdin); return }
	f, err := os.OpenFile(out, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil { os.Exit(2) }
	defer f.Close()
	io.Copy(f, os.Stdin)
}
`
	if err := os.WriteFile(src, []byte(code), 0o644); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("go", "build", "-o", out, src)
	if b, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("build stub sendmail: %v %s", err, b)
	}
	return out
}

type harness struct {
	svc         *emailingest.Service
	sendmailOut string
	maildir     string
	store       *store.Store
}

// newHarness builds a Service wired to a real DB, a fake LLM, a fake resolver,
// and a stub sendmail. Every booking (flights included) flows through the
// planops capture path now that the legacy flight surface is gone. Caller drops
// messages into <maildir>/new/.
func newHarness(t *testing.T, llmResp string, resolverErr error, requireDKIM bool) *harness {
	t.Helper()
	pool := testsupport.NewPool(t)
	s := store.New(pool)

	maildir := t.TempDir()
	sendmailOut := filepath.Join(t.TempDir(), "sent.txt")
	t.Setenv("SENDMAIL_OUT", sendmailOut)

	extractor := emailingest.NewExtractor(&fakeLLM{resp: llmResp}, "test")
	svc := &emailingest.Service{
		Cfg: emailingest.Config{
			MaildirPath:    maildir,
			PollInterval:   50 * time.Millisecond,
			RequireDKIM:    requireDKIM,
			DKIMAuthServID: "ml", // matches the goodMessage Authentication-Results authserv-id
			MaxBodyBytes:   1 << 20,
			IngestAddress:  "flights@flights.example",
			SendmailPath:   buildTestSendmail(t),
			PublicURL:      "https://flights.example",
		},
		Store:     s,
		Extractor: extractor,
		PlanDeps:  planops.Deps{Store: s, Extractor: extractor, Resolver: fakeResolver{err: resolverErr}},
	}
	if err := svc.EnsureDirs(); err != nil {
		t.Fatal(err)
	}
	return &harness{svc: svc, sendmailOut: sendmailOut, maildir: maildir, store: s}
}

// runUntilProcessed runs svc.Run in a goroutine and waits up to timeout for
// the file at maildir/new/name to disappear (success) or land in .failed/.
func (h *harness) runUntilProcessed(t *testing.T, name string, timeout time.Duration) (processedAs string) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	go func() { _ = h.svc.Run(ctx) }()
	newPath := filepath.Join(h.maildir, "new", name)
	failedPath := filepath.Join(h.maildir, ".failed", name)
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if _, err := os.Stat(newPath); os.IsNotExist(err) {
			if _, err := os.Stat(failedPath); err == nil {
				return "failed"
			}
			return "removed"
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("file %s never processed within %s", name, timeout)
	return ""
}

const goodMessage = "From: alice@example.com\r\n" +
	"To: flights@flights.example\r\n" +
	"Subject: x\r\n" +
	"Message-ID: <1@x>\r\n" +
	"Authentication-Results: ml; dkim=pass header.d=example.com\r\n" +
	"Content-Type: text/plain\r\n\r\n" +
	"body text"

func writeMessage(t *testing.T, maildir, name, msg string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(maildir, "new", name), []byte(msg), 0o644); err != nil {
		t.Fatal(err)
	}
}

// flightPlanResp renders a planops-schema LLM response with a single flight
// plan. Email bookings now flow through planops.ExtractPlans (the {"plans":...}
// schema) rather than the legacy {"flights":...} schema.
func flightPlanResp(ident, date string) string {
	return `{"plans":[{"type":"flight","title":"` + ident + `","parts":[
		{"type":"flight","confidence":"high","flight":{"ident":"` + ident + `","date":"` + date + `"}}
	]}]}`
}

// flightPlanRespManual renders a flight plan that also carries the email's own
// origin/dest/times, so planops can fall back to them when the resolver has no
// record (the old flightops manual-fallback path).
func flightPlanRespManual(ident, depDate, arrDate string) string {
	return `{"plans":[{"type":"flight","title":"` + ident + `","parts":[
		{"type":"flight","confidence":"high","flight":{"ident":"` + ident + `","date":"` + depDate + `",
		 "origin_iata":"IST","dest_iata":"LHR","depart_time":"22:30","arrive_date":"` + arrDate + `","arrive_time":"01:15"}}
	]}]}`
}

// soloFlightPart returns the single flight plan part visible to viewer, or fails.
func soloFlightPart(t *testing.T, h *harness, viewer int64) *store.PlanPart {
	t.Helper()
	parts, err := h.store.ListVisiblePlanParts(context.Background(), viewer, store.ListVisiblePlanPartsOpts{Type: "flight"})
	if err != nil {
		t.Fatalf("ListVisiblePlanParts: %v", err)
	}
	if len(parts) != 1 {
		t.Fatalf("expected 1 visible flight part, got %d", len(parts))
	}
	return parts[0]
}

func TestIngest_EndToEnd_Success(t *testing.T) {
	h := newHarness(t,
		flightPlanResp("TK1980", time.Now().AddDate(0, 1, 0).Format("2006-01-02")),
		nil, true)
	ctx := context.Background()
	u, _ := h.store.InviteUser(ctx, store.InvitePayload{Username: "alice"})
	if err := h.store.UpsertVerifiedEmail(ctx, u.ID, "alice@example.com"); err != nil {
		t.Fatal(err)
	}

	writeMessage(t, h.maildir, "1", goodMessage)
	state := h.runUntilProcessed(t, "1", 5*time.Second)
	if state != "removed" {
		t.Fatalf("expected file removed, got %s", state)
	}
	// The reply sendmail stub should have received an RFC822 message.
	body, _ := os.ReadFile(h.sendmailOut)
	if !strings.Contains(string(body), "TK1980") {
		t.Errorf("sendmail output missing flight: %s", body)
	}
}

func TestIngest_DKIMFailed_Poison(t *testing.T) {
	h := newHarness(t, `{"flights":[]}`, nil, true)
	ctx := context.Background()
	u, _ := h.store.InviteUser(ctx, store.InvitePayload{Username: "alice"})
	if err := h.store.UpsertVerifiedEmail(ctx, u.ID, "alice@example.com"); err != nil {
		t.Fatal(err)
	}
	// Message has no Authentication-Results → DKIM fail.
	msg := "From: alice@example.com\r\nMessage-ID: <2@x>\r\nContent-Type: text/plain\r\n\r\nbody"
	writeMessage(t, h.maildir, "2", msg)
	state := h.runUntilProcessed(t, "2", 5*time.Second)
	if state != "failed" {
		t.Errorf("expected .failed/, got %s", state)
	}
}

func TestIngest_DKIMOff_AcceptsAnyway(t *testing.T) {
	h := newHarness(t,
		flightPlanResp("TK1980", time.Now().AddDate(0, 1, 0).Format("2006-01-02")),
		nil, false)
	ctx := context.Background()
	u, _ := h.store.InviteUser(ctx, store.InvitePayload{Username: "alice"})
	if err := h.store.UpsertVerifiedEmail(ctx, u.ID, "alice@example.com"); err != nil {
		t.Fatal(err)
	}
	msg := "From: alice@example.com\r\nMessage-ID: <3@x>\r\nContent-Type: text/plain\r\n\r\nbody"
	writeMessage(t, h.maildir, "3", msg)
	state := h.runUntilProcessed(t, "3", 5*time.Second)
	if state != "removed" {
		t.Errorf("expected removed (DKIM not required), got %s", state)
	}
}

func TestIngest_UnknownSender_Poison(t *testing.T) {
	h := newHarness(t, `{"flights":[]}`, nil, true)
	writeMessage(t, h.maildir, "4", goodMessage) // From: alice@example.com but no user registered
	state := h.runUntilProcessed(t, "4", 5*time.Second)
	if state != "failed" {
		t.Errorf("expected .failed/, got %s", state)
	}
}

func TestIngest_SelfAddressed_Poison(t *testing.T) {
	h := newHarness(t, `{"flights":[]}`, nil, false)
	msg := "From: flights@flights.example\r\nMessage-ID: <5@x>\r\nContent-Type: text/plain\r\n\r\nbody"
	writeMessage(t, h.maildir, "5", msg)
	state := h.runUntilProcessed(t, "5", 5*time.Second)
	if state != "failed" {
		t.Errorf("expected .failed/, got %s", state)
	}
}

// TestIngest_ResolverError_StillCapturedFromEmail covers the post-Wave-3
// behaviour: planops.enrichFlight falls back to the email's own schedule when
// the resolver errors, so an emailed flight is still committed (as a plan with
// a flight part) rather than reported as a hard failure. The reply lists it
// with the "verify the times" note since the schedule wasn't resolver-confirmed.
func TestIngest_ResolverError_StillCapturedFromEmail(t *testing.T) {
	depDate := time.Now().AddDate(0, 1, 0).Format("2006-01-02")
	h := newHarness(t,
		flightPlanResp("TK1980", depDate),
		errors.New("upstream down"), false)
	ctx := context.Background()
	u, _ := h.store.InviteUser(ctx, store.InvitePayload{Username: "alice"})
	if err := h.store.UpsertVerifiedEmail(ctx, u.ID, "alice@example.com"); err != nil {
		t.Fatal(err)
	}
	writeMessage(t, h.maildir, "6", goodMessage)
	state := h.runUntilProcessed(t, "6", 5*time.Second)
	if state != "removed" {
		t.Errorf("expected file removed, got %s", state)
	}
	body, _ := os.ReadFile(h.sendmailOut)
	if !strings.Contains(string(body), "TK1980") {
		t.Errorf("expected reply to list the captured flight, got: %s", body)
	}
	// The flight landed as a plan part the tracker can see.
	soloFlightPart(t, h, u.ID)
}

func TestIngest_ResolverUnscheduled_ManualFallback(t *testing.T) {
	// LLM extracts a flight part with full manual details. Resolver reports the
	// flight is unscheduled. planops.enrichFlight falls back to the email's own
	// schedule, so the flight is captured as a plan with origin/dest from the
	// email, and the reply tells the user to verify the times.
	depDate := time.Now().AddDate(0, 1, 0).Format("2006-01-02")
	arrDate := time.Now().AddDate(0, 1, 0).AddDate(0, 0, 1).Format("2006-01-02")
	h := newHarness(t, flightPlanRespManual("TK1980", depDate, arrDate), providers.ErrFlightUnscheduled, false)
	ctx := context.Background()
	u, _ := h.store.InviteUser(ctx, store.InvitePayload{Username: "alice"})
	if err := h.store.UpsertVerifiedEmail(ctx, u.ID, "alice@example.com"); err != nil {
		t.Fatal(err)
	}
	writeMessage(t, h.maildir, "10", goodMessage)
	state := h.runUntilProcessed(t, "10", 5*time.Second)
	if state != "removed" {
		t.Fatalf("expected removed, got %s", state)
	}
	body, _ := os.ReadFile(h.sendmailOut)
	bs := string(body)
	if !strings.Contains(bs, "TK1980: "+depDate+" (from the email") {
		t.Errorf("expected manual-fallback note in reply, got:\n%s", bs)
	}
	if !strings.Contains(bs, "please check the departure and arrival times") {
		t.Errorf("expected manual trailer in reply, got:\n%s", bs)
	}
	// The flight should be a plan part attached to alice, with the email's IATAs.
	part := soloFlightPart(t, h, u.ID)
	fd, err := h.store.FlightDetailFor(ctx, part.ID)
	if err != nil {
		t.Fatalf("FlightDetailFor: %v", err)
	}
	if fd.Ident != "TK1980" || fd.OriginIATA != "IST" || fd.DestIATA != "LHR" {
		t.Errorf("flight detail wrong: %+v", fd)
	}
}

func TestIngest_ResolverUnscheduled_NoManualDetails_StillCaptured(t *testing.T) {
	// Resolver fails AND the LLM didn't extract manual details. Under the
	// plan model the flight is still captured (with a placeholder schedule from
	// the email's date) rather than discarded — the user can correct it in the
	// UI. This replaces the legacy "hard failure" behaviour.
	depDate := time.Now().AddDate(0, 1, 0).Format("2006-01-02")
	h := newHarness(t, flightPlanResp("TK1980", depDate), providers.ErrFlightUnscheduled, false)
	ctx := context.Background()
	u, _ := h.store.InviteUser(ctx, store.InvitePayload{Username: "alice"})
	if err := h.store.UpsertVerifiedEmail(ctx, u.ID, "alice@example.com"); err != nil {
		t.Fatal(err)
	}
	writeMessage(t, h.maildir, "11", goodMessage)
	state := h.runUntilProcessed(t, "11", 5*time.Second)
	if state != "removed" {
		t.Fatalf("expected removed, got %s", state)
	}
	body, _ := os.ReadFile(h.sendmailOut)
	if !strings.Contains(string(body), "TK1980") {
		t.Errorf("expected reply to list the captured flight, got:\n%s", body)
	}
	soloFlightPart(t, h, u.ID)
}

func TestIngest_MalformedMessage_Poison(t *testing.T) {
	h := newHarness(t, `{"flights":[]}`, nil, false)
	writeMessage(t, h.maildir, "7", "not an email at all")
	state := h.runUntilProcessed(t, "7", 5*time.Second)
	if state != "failed" {
		t.Errorf("expected .failed/, got %s", state)
	}
}

// The legacy SSE-on-insert tests (TestIngest_PublishesSSEOnInsert /
// TestIngest_ManualFallback_PublishesSSE) were removed in Wave 3: email ingest
// now creates plans, and — like the rest of the plan model — does not broadcast
// per-row SSE events on creation. Connected clients pick up new plans on their
// next trip refresh, exactly as for interactive plan creation.

// TestIngest_PlanCapture_AutoCreatesTrip exercises the rewired Service planops
// path: an email with a non-flight booking and no matching trip auto-creates a
// trip and commits the plan against it (surfaced, not silently dropped).
func TestIngest_PlanCapture_AutoCreatesTrip(t *testing.T) {
	// The LLM returns a hotel-only plan. Extract (flights schema) finds no
	// flights; ExtractPlans (plans schema) finds the hotel.
	llmResp := `{"plans":[{"type":"hotel","title":"Hotel Plaza","confirmation_ref":"H1","parts":[
		{"type":"hotel","confidence":"high","start_date":"2026-06-12","end_date":"2026-06-15","hotel":{"property_name":"Hotel Plaza","address":"1 Main St"}}
	]}]}`
	h := newHarness(t, llmResp, nil, false)
	ctx := context.Background()
	u, _ := h.store.InviteUser(ctx, store.InvitePayload{Username: "alice"})
	if err := h.store.UpsertVerifiedEmail(ctx, u.ID, "alice@example.com"); err != nil {
		t.Fatal(err)
	}
	// No pre-existing trips.
	writeMessage(t, h.maildir, "30", goodMessage)
	if state := h.runUntilProcessed(t, "30", 5*time.Second); state != "removed" {
		t.Fatalf("expected removed, got %s", state)
	}
	trips, err := h.store.ListTrips(ctx, u.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(trips) != 1 {
		t.Fatalf("expected 1 auto-created trip, got %d", len(trips))
	}
	plans, err := h.store.PlansByTrip(ctx, trips[0].ID)
	if err != nil || len(plans) != 1 {
		t.Fatalf("PlansByTrip = %d, %v", len(plans), err)
	}
	if plans[0].Type != "hotel" || plans[0].Source != "email" {
		t.Errorf("plan = %+v, want hotel/email", plans[0])
	}
	// The sender starts as a passenger on the trip ingest created for them.
	pax, err := h.store.TripPassengers(ctx, trips[0].ID)
	if err != nil || len(pax) != 1 || pax[0] != u.ID {
		t.Errorf("trip passengers = %v, %v; want [%d]", pax, err, u.ID)
	}
}

// TestIngest_PlanCapture_NamesTripFromDestination verifies an auto-created trip
// is named for where the flight lands ("Trip to <city>"), not after the first
// flight's ident (#21). The resolver enriches the flight to a LHR destination.
func TestIngest_PlanCapture_NamesTripFromDestination(t *testing.T) {
	h := newHarness(t, flightPlanResp("BA286", "2026-06-12"), nil, false)
	ctx := context.Background()
	u, _ := h.store.InviteUser(ctx, store.InvitePayload{Username: "alice"})
	if err := h.store.UpsertVerifiedEmail(ctx, u.ID, "alice@example.com"); err != nil {
		t.Fatal(err)
	}
	writeMessage(t, h.maildir, "32", goodMessage)
	if state := h.runUntilProcessed(t, "32", 5*time.Second); state != "removed" {
		t.Fatalf("expected removed, got %s", state)
	}
	trips, err := h.store.ListTrips(ctx, u.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(trips) != 1 {
		t.Fatalf("expected 1 auto-created trip, got %d", len(trips))
	}
	if trips[0].Name != "Trip to London" {
		t.Errorf("trip name = %q, want %q", trips[0].Name, "Trip to London")
	}
}

// TestIngest_PlanCapture_AttachesToExistingTrip verifies the date-proximity
// selection attaches the ingested plan to an overlapping existing trip rather
// than creating a new one.
func TestIngest_PlanCapture_AttachesToExistingTrip(t *testing.T) {
	llmResp := `{"plans":[{"type":"hotel","title":"Hotel Plaza","confirmation_ref":"H1","parts":[
		{"type":"hotel","confidence":"high","start_date":"2026-06-12","end_date":"2026-06-15","hotel":{"property_name":"Hotel Plaza"}}
	]}]}`
	h := newHarness(t, llmResp, nil, false)
	ctx := context.Background()
	u, _ := h.store.InviteUser(ctx, store.InvitePayload{Username: "alice"})
	if err := h.store.UpsertVerifiedEmail(ctx, u.ID, "alice@example.com"); err != nil {
		t.Fatal(err)
	}
	// Pre-existing trip spanning the hotel's dates (via a flight plan part).
	trip, err := h.store.CreateTrip(ctx, store.CreateTripPayload{Name: "Existing"}, u.ID)
	if err != nil {
		t.Fatal(err)
	}
	out := time.Date(2026, 6, 11, 9, 0, 0, 0, time.UTC)
	in := time.Date(2026, 6, 16, 17, 0, 0, 0, time.UTC)
	if _, err := h.store.CreatePlan(ctx, store.CreatePlanPayload{
		TripID: trip.ID, Type: "flight", Title: "BA1",
		Parts: []store.CreatePlanPartPayload{{
			StartsAt: out, EndsAt: &in,
			Flight:        &store.FlightDetail{Ident: "BA1", ScheduledOut: out, ScheduledIn: in, OriginIATA: "LHR", DestIATA: "JFK"},
			StartTZSource: "floating",
			EndTZSource:   "floating",
		}},
	}, u.ID); err != nil {
		t.Fatal(err)
	}

	writeMessage(t, h.maildir, "31", goodMessage)
	if state := h.runUntilProcessed(t, "31", 5*time.Second); state != "removed" {
		t.Fatalf("expected removed, got %s", state)
	}
	trips, err := h.store.ListTrips(ctx, u.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(trips) != 1 {
		t.Fatalf("expected the hotel to attach to the existing trip (1 trip), got %d", len(trips))
	}
	plans, _ := h.store.PlansByTrip(ctx, trip.ID)
	var hotels int
	for _, p := range plans {
		if p.Type == "hotel" {
			hotels++
		}
	}
	if hotels != 1 {
		t.Errorf("expected 1 hotel plan on existing trip, got %d", hotels)
	}
}

// TestIngest_PlanCapture_BatchStaysOneTrip covers a round trip ticketed as two
// one-way segments under different PNRs, two days apart, arriving in a single
// booking email (the real Vienna⇄Sofia conference case). Previously each leg was
// placed independently by date proximity: the outbound created "Trip to Sofia",
// then the return leg (48h later, outside the 24h adjacency window) created a
// second "Trip to Vienna". A single email is one trip, so both legs must land in
// one trip, named for the outbound destination and spanning both dates.
func TestIngest_PlanCapture_BatchStaysOneTrip(t *testing.T) {
	llmResp := `{"plans":[
		{"type":"flight","title":"OS775","confirmation_ref":"AAAAAA","parts":[
			{"type":"flight","confidence":"high","flight":{"ident":"OS775","date":"2026-10-12","origin_iata":"VIE","dest_iata":"SOF","depart_time":"13:40","arrive_date":"2026-10-12","arrive_time":"15:00"}}]},
		{"type":"flight","title":"OS772","confirmation_ref":"BBBBBB","parts":[
			{"type":"flight","confidence":"high","flight":{"ident":"OS772","date":"2026-10-14","origin_iata":"SOF","dest_iata":"VIE","depart_time":"09:25","arrive_date":"2026-10-14","arrive_time":"10:45"}}]}
	]}`
	// resolverErr set so both legs fall back to the email's own schedule and keep
	// their VIE/SOF endpoints rather than the fake resolver's IST→LHR.
	h := newHarness(t, llmResp, errors.New("no resolver"), false)
	ctx := context.Background()
	u, _ := h.store.InviteUser(ctx, store.InvitePayload{Username: "alice"})
	if err := h.store.UpsertVerifiedEmail(ctx, u.ID, "alice@example.com"); err != nil {
		t.Fatal(err)
	}
	writeMessage(t, h.maildir, "33", goodMessage)
	if state := h.runUntilProcessed(t, "33", 5*time.Second); state != "removed" {
		t.Fatalf("expected removed, got %s", state)
	}
	trips, err := h.store.ListTrips(ctx, u.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(trips) != 1 {
		var names []string
		for _, tr := range trips {
			names = append(names, tr.Name)
		}
		t.Fatalf("expected both legs in 1 trip, got %d: %v", len(trips), names)
	}
	if trips[0].Name != "Trip to Sofia" {
		t.Errorf("trip name = %q, want %q (outbound destination)", trips[0].Name, "Trip to Sofia")
	}
	// The trip spans both legs, not just the outbound day.
	if trips[0].StartsOn == nil || trips[0].StartsOn.Format("2006-01-02") != "2026-10-12" {
		t.Errorf("trip StartsOn = %v, want 2026-10-12", trips[0].StartsOn)
	}
	if trips[0].EndsOn == nil || trips[0].EndsOn.Format("2006-01-02") != "2026-10-14" {
		t.Errorf("trip EndsOn = %v, want 2026-10-14", trips[0].EndsOn)
	}
	plans, err := h.store.PlansByTrip(ctx, trips[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	var flights int
	for _, p := range plans {
		if p.Type == "flight" {
			flights++
		}
	}
	if flights != 2 {
		t.Errorf("expected 2 flight plans on the trip, got %d", flights)
	}
	// A round trip (out and back) is one coherent journey, so the reply must not
	// nag about it possibly being several trips.
	body, _ := os.ReadFile(h.sendmailOut)
	if strings.Contains(string(body), "more than one trip") {
		t.Errorf("round trip should not trigger the multi-trip hint, got: %s", body)
	}
}

// TestIngest_PlanCapture_MultiTripHint covers two genuinely disconnected one-way
// flights arriving in one email: they don't chain (LHR→JFK then CDG→FCO), so
// while we still keep them in one trip, the confirmation reply flags that they
// might be separate trips and invites the user to split them.
func TestIngest_PlanCapture_MultiTripHint(t *testing.T) {
	llmResp := `{"plans":[
		{"type":"flight","title":"BA117","confirmation_ref":"AAA111","parts":[
			{"type":"flight","confidence":"high","flight":{"ident":"BA117","date":"2026-10-12","origin_iata":"LHR","dest_iata":"JFK","depart_time":"10:00","arrive_date":"2026-10-12","arrive_time":"13:00"}}]},
		{"type":"flight","title":"AF1504","confirmation_ref":"BBB222","parts":[
			{"type":"flight","confidence":"high","flight":{"ident":"AF1504","date":"2026-10-20","origin_iata":"CDG","dest_iata":"FCO","depart_time":"09:00","arrive_date":"2026-10-20","arrive_time":"11:00"}}]}
	]}`
	h := newHarness(t, llmResp, errors.New("no resolver"), false)
	ctx := context.Background()
	u, _ := h.store.InviteUser(ctx, store.InvitePayload{Username: "alice"})
	if err := h.store.UpsertVerifiedEmail(ctx, u.ID, "alice@example.com"); err != nil {
		t.Fatal(err)
	}
	writeMessage(t, h.maildir, "34", goodMessage)
	if state := h.runUntilProcessed(t, "34", 5*time.Second); state != "removed" {
		t.Fatalf("expected removed, got %s", state)
	}
	// Still merged into a single trip.
	trips, err := h.store.ListTrips(ctx, u.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(trips) != 1 {
		t.Fatalf("expected 1 trip, got %d", len(trips))
	}
	// The reply flags the possible split and names the trip they were merged into.
	body, _ := os.ReadFile(h.sendmailOut)
	if !strings.Contains(string(body), "more than one trip") {
		t.Errorf("expected the multi-trip hint in the reply, got: %s", body)
	}
	if !strings.Contains(string(body), trips[0].Name) {
		t.Errorf("expected the hint to name the trip %q, got: %s", trips[0].Name, body)
	}
}

// TestIngest_GeocodesAndPublishes verifies the ingest path geocodes an addressed
// booking (so it plots on the map) and publishes trip.updated + plan.updated (so
// open clients pick it up live) — the two gaps that previously left a forwarded
// hotel coordinate-less and invisible until a manual refresh.
func TestIngest_GeocodesAndPublishes(t *testing.T) {
	llmResp := `{"plans":[{"type":"hotel","title":"Brussels Marriott","confirmation_ref":"H9","parts":[
		{"type":"hotel","confidence":"high","start_date":"2026-06-12","end_date":"2026-06-15","start_address":"Grand Place 1, Brussels","hotel":{"property_name":"Brussels Marriott","address":"Grand Place 1, Brussels"}}
	]}]}`
	h := newHarness(t, llmResp, nil, false)
	hub := sse.NewHub()
	h.svc.Hub = hub
	h.svc.GeoResolver = geoResolver(fakeGeocoder{lat: 50.8466, lon: 4.3528})

	ctx := context.Background()
	u, _ := h.store.InviteUser(ctx, store.InvitePayload{Username: "alice"})
	if err := h.store.UpsertVerifiedEmail(ctx, u.ID, "alice@example.com"); err != nil {
		t.Fatal(err)
	}
	events, unsub := hub.Subscribe(sse.Subscription{ViewerID: u.ID})
	defer unsub()

	writeMessage(t, h.maildir, "50", goodMessage)
	if state := h.runUntilProcessed(t, "50", 5*time.Second); state != "removed" {
		t.Fatalf("expected removed, got %s", state)
	}

	// The committed hotel part now carries coordinates from the geocoder.
	trips, _ := h.store.ListTrips(ctx, u.ID)
	if len(trips) != 1 {
		t.Fatalf("trips = %d, want 1", len(trips))
	}
	plans, _ := h.store.PlansByTrip(ctx, trips[0].ID)
	if len(plans) != 1 {
		t.Fatalf("plans = %d, want 1", len(plans))
	}
	parts, _ := h.store.PartsByPlan(ctx, plans[0].ID)
	if len(parts) != 1 || parts[0].StartLat == nil || parts[0].StartLon == nil {
		t.Fatalf("hotel part not geocoded: %+v", parts)
	}
	if *parts[0].StartLat != 50.8466 || *parts[0].StartLon != 4.3528 {
		t.Errorf("coords = (%v, %v), want (50.8466, 4.3528)", *parts[0].StartLat, *parts[0].StartLon)
	}

	// It published both trip.updated (trips-list refresh) and plan.updated
	// (open-trip + tracker refresh) so clients pick it up without a reload.
	got := map[string]bool{}
	timeout := time.After(2 * time.Second)
	for len(got) < 2 {
		select {
		case ev := <-events:
			got[ev.Type] = true
		case <-timeout:
			t.Fatalf("missing SSE events, got %v", got)
		}
	}
	if !got["trip.updated"] || !got["plan.updated"] {
		t.Errorf("events = %v, want trip.updated + plan.updated", got)
	}
}

func TestIngest_RateLimit_OverCapPoison(t *testing.T) {
	h := newHarness(t, `{"plans":[]}`, nil, true)
	h.svc.Cfg.RateLimitPerDay = 3
	ctx := context.Background()
	u, _ := h.store.InviteUser(ctx, store.InvitePayload{Username: "alice"})
	if err := h.store.UpsertVerifiedEmail(ctx, u.ID, "alice@example.com"); err != nil {
		t.Fatal(err)
	}
	// Seed the cap's worth of prior ingestions in the window.
	for i := 0; i < 3; i++ {
		if _, err := h.store.InsertEmailIngest(ctx, store.EmailIngestPayload{
			FromAddress: "alice@example.com", Status: "accepted", UserID: &u.ID,
		}); err != nil {
			t.Fatal(err)
		}
	}
	writeMessage(t, h.maildir, "62", goodMessage)
	if state := h.runUntilProcessed(t, "62", 5*time.Second); state != "failed" {
		t.Errorf("expected .failed/ (over rate limit), got %s", state)
	}
	// The over-limit message is itself recorded (so the audit reflects the abuse
	// and the count keeps the sender blocked for the window).
	n, err := h.store.CountEmailIngestsSince(ctx, u.ID, time.Now().Add(-24*time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if n != 4 {
		t.Errorf("ingest count = %d, want 4 (3 seeded + 1 rate_limited row)", n)
	}
}

func TestIngest_RateLimit_UnderCapAccepted(t *testing.T) {
	h := newHarness(t,
		flightPlanResp("TK1980", time.Now().AddDate(0, 1, 0).Format("2006-01-02")),
		nil, true)
	h.svc.Cfg.RateLimitPerDay = 3
	ctx := context.Background()
	u, _ := h.store.InviteUser(ctx, store.InvitePayload{Username: "alice"})
	if err := h.store.UpsertVerifiedEmail(ctx, u.ID, "alice@example.com"); err != nil {
		t.Fatal(err)
	}
	// Two prior ingestions — still under the cap of 3.
	for i := 0; i < 2; i++ {
		if _, err := h.store.InsertEmailIngest(ctx, store.EmailIngestPayload{
			FromAddress: "alice@example.com", Status: "accepted", UserID: &u.ID,
		}); err != nil {
			t.Fatal(err)
		}
	}
	writeMessage(t, h.maildir, "63", goodMessage)
	if state := h.runUntilProcessed(t, "63", 5*time.Second); state != "removed" {
		t.Errorf("expected removed (under rate limit), got %s", state)
	}
}
