package poller

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/dpage/aerly/internal/api"
	"github.com/dpage/aerly/internal/providers"
	"github.com/dpage/aerly/internal/sse"
	"github.com/dpage/aerly/internal/store"
	"github.com/dpage/aerly/internal/timing"
)

// captureMailer records the messages a poller's email channel would have sent.
type captureMailer struct {
	mu   sync.Mutex
	sent []string
}

func (c *captureMailer) send(_ context.Context, _, _, msg string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.sent = append(c.sent, msg)
	return nil
}

func (c *captureMailer) count() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.sent)
}

// setEstimatedOut writes an estimated departure on the part's flight_details,
// simulating what a resolver/tracker would persist when a delay is published.
func setEstimatedOut(t *testing.T, s *store.Store, partID int64, est time.Time) {
	t.Helper()
	if _, err := s.Pool().Exec(context.Background(),
		`UPDATE flight_details SET estimated_out = $2 WHERE plan_part_id = $1`,
		partID, est); err != nil {
		t.Fatalf("set estimated_out: %v", err)
	}
}

func setStatus(t *testing.T, s *store.Store, partID int64, status string) {
	t.Helper()
	if _, err := s.Pool().Exec(context.Background(),
		`UPDATE flight_details SET flight_status = $2 WHERE plan_part_id = $1`,
		partID, status); err != nil {
		t.Fatalf("set status: %v", err)
	}
}

// setOriginGate writes the departure gate on the part's flight_details,
// simulating what RefreshFlightPartGate persists when the provider reports it.
func setOriginGate(t *testing.T, s *store.Store, partID int64, gate string) {
	t.Helper()
	if _, err := s.Pool().Exec(context.Background(),
		`UPDATE flight_details SET origin_gate = $2 WHERE plan_part_id = $1`,
		partID, gate); err != nil {
		t.Fatalf("set origin_gate: %v", err)
	}
}

// setDestBelt writes the arrival baggage belt on the part's flight_details,
// simulating what RefreshFlightPartBelt persists when the provider reports it.
func setDestBelt(t *testing.T, s *store.Store, partID int64, belt string) {
	t.Helper()
	if _, err := s.Pool().Exec(context.Background(),
		`UPDATE flight_details SET dest_baggage_belt = $2 WHERE plan_part_id = $1`,
		partID, belt); err != nil {
		t.Fatalf("set dest_baggage_belt: %v", err)
	}
}

// alertPoller builds a poller wired with a capture mailer + email enabled.
func alertPoller(t *testing.T) (*Poller, *store.Store, *sse.Hub, *captureMailer) {
	t.Helper()
	p, s, hub := newPoller(t, &mockTracker{}, time.Minute)
	cap := &captureMailer{}
	p.MailFromAddress = "alerts@aerly.test"
	p.SendmailPath = "/bin/true"
	p.PublicURL = "http://localhost:8080"
	p.SendAlertEmail = cap.send
	return p, s, hub, cap
}

// drainAlerts collects alert.created payloads delivered to a subscription until
// a short quiet period. Returns the decoded alerts.
func drainAlerts(t *testing.T, ch <-chan sse.Event) []api.FlightAlertDTO {
	t.Helper()
	var out []api.FlightAlertDTO
	for {
		select {
		case ev := <-ch:
			if ev.Type != "alert.created" {
				continue
			}
			var dto api.NotificationsDTO
			if err := json.Unmarshal(ev.Data, &dto); err != nil {
				t.Fatalf("unmarshal alert: %v", err)
			}
			if dto.Alert != nil {
				out = append(out, *dto.Alert)
			}
		case <-time.After(150 * time.Millisecond):
			return out
		}
	}
}

// TestSnapshotAndSignature exercises the pure snapshot/signature
// helpers directly: the delay-clamp (negative effective-out → 0), the
// estimated-out fallback when there's no actual time, and the belt/terminal
// components of the dedupe signature.
func TestSnapshotAndSignature(t *testing.T) {
	out := time.Date(2026, 6, 3, 10, 0, 0, 0, time.UTC)

	// No estimated/actual departure → no delay reported.
	noTimes := &store.Flight{Status: "Scheduled", ScheduledOut: out}
	if st := snapshot(noTimes); st.hasDelay {
		t.Errorf("a flight with only a scheduled time should report no delay: %+v", st)
	}

	// Estimated-out earlier than scheduled → delay clamps to 0 (not negative).
	early := out.Add(-20 * time.Minute)
	earlyF := &store.Flight{Status: "Scheduled", ScheduledOut: out, EstimatedOut: &early}
	if st := snapshot(earlyF); !st.hasDelay || st.delayMin != 0 {
		t.Errorf("an early estimate should clamp the delay to 0, got %+v", st)
	}

	// Wheels-off is ignored for the delay measurement: actual_out is a runway
	// time and runs a taxi-length later than the off-block time it would be
	// subtracted from, so a flight that pushed back ten late and then taxied
	// for thirty is thirty minutes delayed, not forty.
	act := out.Add(40 * time.Minute)
	est := out.Add(10 * time.Minute)
	bothF := &store.Flight{Status: "Enroute", ScheduledOut: out, ActualOut: &act, EstimatedOut: &est}
	if st := snapshot(bothF); !st.hasDelay || st.delayMin != 10 {
		t.Errorf("delay from estimated_out = %+v, want 10", st)
	}

	// The same with a deeper wheels-off: off-block 40 late, wheels-off 55
	// late, is a 40-minute delay.
	est40, act55 := out.Add(40*time.Minute), out.Add(55*time.Minute)
	deepF := &store.Flight{Status: "Enroute", ScheduledOut: out, EstimatedOut: &est40, ActualOut: &act55}
	if st := snapshot(deepF); !st.hasDelay || st.delayMin != 40 {
		t.Errorf("off-block 40m, wheels-off 55m: delay = %+v, want 40", st)
	}

	// Wheels-off on its own reports no delay at all, rather than a phantom one
	// the size of the taxi out.
	offOnly := &store.Flight{Status: "Enroute", ScheduledOut: out, ActualOut: &act}
	if st := snapshot(offOnly); st.hasDelay {
		t.Errorf("wheels-off alone must not manufacture a delay: %+v", st)
	}

	// Departed: an observed wheels-off, or a derived Enroute/Arrived status.
	if st := snapshot(offOnly); !st.departed {
		t.Errorf("wheels-off should mark the flight departed: %+v", st)
	}
	for _, status := range []string{"Enroute", "Arrived"} {
		if st := snapshot(&store.Flight{Status: status, ScheduledOut: out}); !st.departed {
			t.Errorf("status %s should mark the flight departed: %+v", status, st)
		}
	}
	if st := snapshot(earlyF); st.departed {
		t.Errorf("a Scheduled flight with no wheels-off has not departed: %+v", st)
	}
	// A deeper delay alerts before departure and is silent after it.
	before := alertState{status: "Scheduled", hasDelay: true, delayMin: 30}
	if got := changeKind(alertState{}, before); got != "delayed" {
		t.Errorf("pre-departure delay kind = %q, want delayed", got)
	}
	after := before
	after.departed = true
	if got := changeKind(alertState{}, after); got != "" {
		t.Errorf("post-departure delay kind = %q, want none", got)
	}

	// Belt and destination-terminal both fold into the signature.
	full := alertState{
		status: "Scheduled", destBelt: "7", destTerminal: "2", originTerminal: "1",
		originGate: "A1", destGate: "B2", hasDelay: true, delayMin: 30,
	}
	sig := alertSignature(full)
	for _, want := range []string{"delay:30", "ogate:A1", "dgate:B2", "belt:7", "oterm:1", "dterm:2"} {
		if !strings.Contains(sig, want) {
			t.Errorf("signature %q missing %q", sig, want)
		}
	}
}

// TestChangeDetail exercises the changeDetail phrasing branches that the
// end-to-end alert tests don't reach: a delay with no effective-out time, an
// arrival-gate change, and an arrival-terminal change.
func TestChangeDetail(t *testing.T) {
	out := time.Date(2026, 6, 3, 10, 0, 0, 0, time.UTC)
	noEff := &store.Flight{ScheduledOut: out} // no estimated/actual → no eff time
	if got := changeDetail("delayed", alertState{}, alertState{}, noEff); got != "now delayed" {
		t.Errorf("delayed with no eff time = %q, want 'now delayed'", got)
	}

	// Arrival gate moved (origin unchanged) → arrival phrasing.
	prev := alertState{destGate: "C1"}
	cur := alertState{destGate: "C3"}
	if got := changeDetail("arrival_gate", prev, cur, noEff); got != "now arrives at gate C3" {
		t.Errorf("dest-gate detail = %q", got)
	}
	// Nothing at either end matches the kind → the generic phrasing.
	if got := changeDetail("gate", alertState{}, alertState{}, noEff); got != "gate changed" {
		t.Errorf("unmatched gate detail = %q", got)
	}
	if got := changeDetail("gate_assigned", alertState{}, alertState{}, noEff); got != "gate assigned" {
		t.Errorf("unmatched gate_assigned detail = %q", got)
	}
	if got := changeDetail("arrival_gate", alertState{}, alertState{}, noEff); got != "gate changed" {
		t.Errorf("unmatched arrival_gate detail = %q", got)
	}
	if got := changeDetail("arrival_gate_assigned", alertState{}, alertState{}, noEff); got != "gate assigned" {
		t.Errorf("unmatched arrival_gate_assigned detail = %q", got)
	}

	// Arrival terminal moved (origin unchanged) → arrival phrasing.
	prevT := alertState{originTerminal: "5", destTerminal: "2"}
	curT := alertState{originTerminal: "5", destTerminal: "4"}
	if got := changeDetail("terminal", prevT, curT, noEff); got != "now arrives at terminal 4" {
		t.Errorf("dest-terminal detail = %q", got)
	}

	// A reinstatement with no revised departure stands alone.
	if got := changeDetail("reinstated", alertState{}, alertState{}, noEff); got != "" {
		t.Errorf("reinstated with no delay detail = %q, want none", got)
	}
}

// TestChangeDetail_DelayQuotedInAirportTime: a revised departure is quoted on
// the departure airport's clock, not UTC (issue #117), and falls back to UTC
// only when the airport can't be placed at all.
func TestChangeDetail_DelayQuotedInAirportTime(t *testing.T) {
	out := time.Date(2026, 6, 3, 12, 0, 0, 0, time.UTC)
	eff := out.Add(35 * time.Minute)
	jfk := &store.Flight{OriginIATA: "JFK", ScheduledOut: out, EstimatedOut: &eff}
	if got := changeDetail("delayed", alertState{}, alertState{}, jfk); got != "now departing 08:35 New York (UTC-4)" {
		t.Errorf("JFK delay detail = %q, want 'now departing 08:35 New York (UTC-4)'", got)
	}

	// Nothing to place the airport by → UTC, as before.
	unknown := &store.Flight{OriginIATA: "ZZZ", ScheduledOut: out, EstimatedOut: &eff}
	if got := changeDetail("delayed", alertState{}, alertState{}, unknown); got != "now departing 12:35 UTC" {
		t.Errorf("unplaceable delay detail = %q, want 'now departing 12:35 UTC'", got)
	}

	// A recipient with a home zone sees the unplaceable time on their own
	// clock, labelled, and with no second "your time" to compare it against.
	if got := recipientDetail("delayed", "", unknown, "Europe/London"); got != "now departing 13:35 UTC+1" {
		t.Errorf("unplaceable delay detail at home = %q, want 'now departing 13:35 UTC+1'", got)
	}
	// A reinstatement carrying the revised departure gets the same treatment,
	// and one without stays bare.
	if got := recipientDetail("reinstated", "now departing 12:35 UTC", unknown, "Europe/London"); got != "now departing 13:35 UTC+1" {
		t.Errorf("reinstated detail at home = %q, want 'now departing 13:35 UTC+1'", got)
	}
	if got := recipientDetail("reinstated", "", unknown, "Europe/London"); got != "" {
		t.Errorf("bare reinstated detail at home = %q, want none", got)
	}
}

// TestAlert_DedupeSigMatchSuppressesReAlert covers the stored-signature match
// branch (151-153): a change whose kind is non-empty but whose signature equals
// the last one we stamped is suppressed. We alert once (stamping the sig), then
// replay the SAME pre-state so changeKind is still "delayed" but the signature
// is unchanged.
func TestAlert_DedupeSigMatchSuppressesReAlert(t *testing.T) {
	p, s, hub, _ := alertPoller(t)
	ctx := context.Background()
	owner := seedUser(t, s)
	now := time.Now()
	f, err := mkPart(ctx, s, partSeed{
		Ident: "BA700", ScheduledOut: now.Add(time.Hour), ScheduledIn: now.Add(3 * time.Hour),
		OriginIATA: "LHR", DestIATA: "JFK",
	}, owner)
	if err != nil {
		t.Fatalf("mkPart: %v", err)
	}
	ch, unsub := hub.Subscribe(sse.Subscription{ViewerID: owner})
	defer unsub()

	prev := f // no delay
	setEstimatedOut(t, s, f.ID, f.ScheduledOut.Add(45*time.Minute))
	p.maybeAlert(ctx, prev, f.ID, true) // alerts + stamps sig "delay:45"
	if got := drainAlerts(t, ch); len(got) != 1 {
		t.Fatalf("first delay: expected 1 alert, got %d", len(got))
	}

	// Replay with the same no-delay prev: changeKind is "delayed" again, but the
	// stored signature already equals the current one → suppressed.
	p.maybeAlert(ctx, prev, f.ID, true)
	if got := drainAlerts(t, ch); len(got) != 0 {
		t.Fatalf("sig-match replay should be suppressed, got %d", len(got))
	}
}

// TestAlert_LookupErrorsAreSwallowed covers the early-return error branches in
// maybeAlert (FlightPartByID, dedupe-sig read, TrackerPartRow,
// AlertRecipientsWithPrefs) and the SetFlightPartAlertSig stamp error, all via a
// cancelled context: maybeAlert must log and bail without panicking and without
// emitting an alert.
func TestAlert_LookupErrorsAreSwallowed(t *testing.T) {
	p, s, hub, cap := alertPoller(t)
	owner := seedUser(t, s)
	now := time.Now()
	f, err := mkPart(context.Background(), s, partSeed{
		Ident: "BA800", ScheduledOut: now.Add(time.Hour), ScheduledIn: now.Add(3 * time.Hour),
		OriginIATA: "LHR", DestIATA: "JFK",
	}, owner)
	if err != nil {
		t.Fatalf("mkPart: %v", err)
	}
	ch, unsub := hub.Subscribe(sse.Subscription{ViewerID: owner})
	defer unsub()

	ctx, cancel := context.WithCancel(context.Background())
	cancel() // FlightPartByID errors → maybeAlert returns at the first guard

	p.maybeAlert(ctx, f, f.ID, true) // must not panic

	if got := drainAlerts(t, ch); len(got) != 0 {
		t.Fatalf("a cancelled context must not emit an alert, got %d", len(got))
	}
	if cap.count() != 0 {
		t.Fatalf("a cancelled context must not send email, got %d", cap.count())
	}
}

// TestPublishAlert_InsertErrorSkipsBroadcast covers the InsertFlightAlert error
// branch in publishAlert: a cancelled context fails the persist, so no SSE event
// is pushed (no orphan event without a backing row).
func TestPublishAlert_InsertErrorSkipsBroadcast(t *testing.T) {
	p, s, hub, _ := alertPoller(t)
	owner := seedUser(t, s)
	now := time.Now()
	f, err := mkPart(context.Background(), s, partSeed{
		Ident: "BA810", ScheduledOut: now.Add(time.Hour), ScheduledIn: now.Add(3 * time.Hour),
		OriginIATA: "LHR", DestIATA: "JFK",
	}, owner)
	if err != nil {
		t.Fatalf("mkPart: %v", err)
	}
	tp, err := s.TrackerPartRow(context.Background(), f.ID)
	if err != nil {
		t.Fatalf("tracker row: %v", err)
	}
	ch, unsub := hub.Subscribe(sse.Subscription{ViewerID: owner})
	defer unsub()

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	p.publishAlert(ctx, owner, tp, "BA810", "delayed", "now delayed")

	select {
	case ev := <-ch:
		t.Errorf("no SSE event expected when the insert fails, got %s", ev.Type)
	case <-time.After(150 * time.Millisecond):
	}
}

// TestPublishAlert_MarshalErrorSkipsBroadcast covers the marshal-failure branch
// in publishAlert: the row persists but the SSE encode fails, so no event is
// pushed.
func TestPublishAlert_MarshalErrorSkipsBroadcast(t *testing.T) {
	p, s, hub, _ := alertPoller(t)
	ctx := context.Background()
	owner := seedUser(t, s)
	now := time.Now()
	f, err := mkPart(ctx, s, partSeed{
		Ident: "BA820", ScheduledOut: now.Add(time.Hour), ScheduledIn: now.Add(3 * time.Hour),
		OriginIATA: "LHR", DestIATA: "JFK",
	}, owner)
	if err != nil {
		t.Fatalf("mkPart: %v", err)
	}
	tp, err := s.TrackerPartRow(ctx, f.ID)
	if err != nil {
		t.Fatalf("tracker row: %v", err)
	}
	ch, unsub := hub.Subscribe(sse.Subscription{ViewerID: owner})
	defer unsub()

	failMarshal(t)
	p.publishAlert(ctx, owner, tp, "BA820", "delayed", "now delayed")

	select {
	case ev := <-ch:
		t.Errorf("no SSE event expected when marshal fails, got %s", ev.Type)
	case <-time.After(150 * time.Millisecond):
	}
	// The backing row was still persisted before the marshal step.
	rows, _ := s.ListFlightAlerts(ctx, owner, 10)
	if len(rows) != 1 {
		t.Fatalf("expected the alert row to persist before the marshal failure, got %d", len(rows))
	}
}

// TestPushAlert_KindPrefErrorSwallowed covers the PushKindEnabled error branch
// in pushAlert: a cancelled context fails the pref lookup, so pushAlert logs and
// returns without sending (and without panicking).
func TestPushAlert_KindPrefErrorSwallowed(t *testing.T) {
	p, s, _, _ := alertPoller(t)
	fp := &fakePusher{enabled: true}
	p.Push = fp
	owner := seedUser(t, s)
	now := time.Now()
	f, err := mkPart(context.Background(), s, partSeed{
		Ident: "BA830", ScheduledOut: now.Add(time.Hour), ScheduledIn: now.Add(3 * time.Hour),
		OriginIATA: "LHR", DestIATA: "JFK",
	}, owner)
	if err != nil {
		t.Fatalf("mkPart: %v", err)
	}
	tp, err := s.TrackerPartRow(context.Background(), f.ID)
	if err != nil {
		t.Fatalf("tracker row: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	cancel() // PushKindEnabled errors → pushAlert returns before Send
	p.pushAlert(ctx, owner, tp, "BA830", "now delayed")

	if fp.count() != 0 {
		t.Fatalf("no push expected when the kind-pref lookup fails, got %d", fp.count())
	}
}

// TestSendAlertEmail_Branches covers sendAlertEmail's MailFrom-empty early
// return, the send==nil fall-back to mailer.Send, and the send-error log path.
func TestSendAlertEmail_Branches(t *testing.T) {
	ctx := context.Background()

	// (a) No MailFromAddress configured → early return, nothing sent.
	p1, _, _ := newPoller(t, &mockTracker{}, time.Minute)
	p1.sendAlertEmail(ctx, "to@aerly.test", "", &store.Flight{Ident: "BA900"}, "delayed", "now delayed") // no-op

	// (b) Send==nil → defaults to mailer.Send with a no-op sendmail (/bin/true).
	p2, _, _ := newPoller(t, &mockTracker{}, time.Minute)
	p2.MailFromAddress = "alerts@aerly.test"
	p2.SendmailPath = "/bin/true"
	p2.PublicURL = "http://localhost:8080"
	p2.sendAlertEmail(ctx, "to@aerly.test", "", &store.Flight{Ident: "BA901"}, "cancelled", "") // default mailer

	// (c) A failing Send is logged and swallowed (no panic, no propagation).
	p3, _, _ := newPoller(t, &mockTracker{}, time.Minute)
	p3.MailFromAddress = "alerts@aerly.test"
	p3.SendmailPath = "/bin/true"
	p3.SendAlertEmail = func(context.Context, string, string, string) error {
		return errors.New("sendmail pipe broke")
	}
	p3.sendAlertEmail(ctx, "to@aerly.test", "", &store.Flight{Ident: "BA902"}, "gate", "now departs gate B32")
}

func TestAlert_DelayBelowThresholdDoesNotAlert(t *testing.T) {
	p, s, hub, cap := alertPoller(t)
	ctx := context.Background()
	owner := seedUser(t, s)
	if err := s.UpsertVerifiedEmail(ctx, owner, "owner@aerly.test"); err != nil {
		t.Fatalf("verify email: %v", err)
	}
	now := time.Now()
	f, err := mkPart(ctx, s, partSeed{
		Ident: "BA100", ScheduledOut: now.Add(time.Hour), ScheduledIn: now.Add(3 * time.Hour),
		OriginIATA: "LHR", DestIATA: "JFK",
	}, owner)
	if err != nil {
		t.Fatalf("mkPart: %v", err)
	}

	ch, unsub := hub.Subscribe(sse.Subscription{ViewerID: owner})
	defer unsub()

	prev := f // no delay yet
	// 10-minute delay: below the 15-minute default threshold.
	setEstimatedOut(t, s, f.ID, f.ScheduledOut.Add(10*time.Minute))
	p.maybeAlert(ctx, prev, f.ID, true)

	if got := drainAlerts(t, ch); len(got) != 0 {
		t.Fatalf("expected no in-app alert below threshold, got %d", len(got))
	}
	if cap.count() != 0 {
		t.Fatalf("expected no email below threshold, got %d", cap.count())
	}
}

func TestAlert_DelayAboveThresholdAlerts(t *testing.T) {
	p, s, hub, cap := alertPoller(t)
	ctx := context.Background()
	owner := seedUser(t, s)
	if err := s.UpsertVerifiedEmail(ctx, owner, "owner@aerly.test"); err != nil {
		t.Fatalf("verify email: %v", err)
	}
	now := time.Now()
	f, err := mkPart(ctx, s, partSeed{
		Ident: "BA200", ScheduledOut: now.Add(time.Hour), ScheduledIn: now.Add(3 * time.Hour),
		OriginIATA: "LHR", DestIATA: "JFK",
	}, owner)
	if err != nil {
		t.Fatalf("mkPart: %v", err)
	}
	ch, unsub := hub.Subscribe(sse.Subscription{ViewerID: owner})
	defer unsub()

	prev := f
	setEstimatedOut(t, s, f.ID, f.ScheduledOut.Add(45*time.Minute))
	p.maybeAlert(ctx, prev, f.ID, true)

	got := drainAlerts(t, ch)
	if len(got) != 1 {
		t.Fatalf("expected 1 in-app alert, got %d", len(got))
	}
	if got[0].Kind != "delayed" || got[0].Ident != "BA200" {
		t.Fatalf("unexpected alert: %+v", got[0])
	}
	if cap.count() != 1 {
		t.Fatalf("expected 1 email, got %d", cap.count())
	}
}

// TestAlert_NoDelayAlertOnceDeparted: a flight that pushed back on time and
// then taxied for half an hour must not alert as delayed when the provider
// moves its revised departure to the takeoff time. Seen on a Heathrow
// departure, where the "now delayed" alert arrived after the aircraft was
// airborne. Gate-style always-alerts are unaffected.
func TestAlert_NoDelayAlertOnceDeparted(t *testing.T) {
	p, s, hub, cap := alertPoller(t)
	ctx := context.Background()
	owner := seedUser(t, s)
	if err := s.UpsertVerifiedEmail(ctx, owner, "owner@aerly.test"); err != nil {
		t.Fatalf("verify email: %v", err)
	}
	now := time.Now()
	f, err := mkPart(ctx, s, partSeed{
		Ident: "BA300", ScheduledOut: now.Add(-40 * time.Minute), ScheduledIn: now.Add(7 * time.Hour),
		OriginIATA: "LHR", DestIATA: "IAD",
	}, owner)
	if err != nil {
		t.Fatalf("mkPart: %v", err)
	}
	ch, unsub := hub.Subscribe(sse.Subscription{ViewerID: owner})
	defer unsub()

	prev := f
	// Revised departure lands on the takeoff time, 26 minutes after schedule,
	// and the status re-derivation has the flight Enroute.
	setEstimatedOut(t, s, f.ID, f.ScheduledOut.Add(26*time.Minute))
	setStatus(t, s, f.ID, "Enroute")
	p.maybeAlert(ctx, prev, f.ID, true)

	if got := drainAlerts(t, ch); len(got) != 0 {
		t.Fatalf("expected no delay alert after departure, got %+v", got)
	}
	if cap.count() != 0 {
		t.Fatalf("expected no email after departure, got %d", cap.count())
	}
}

func TestAlert_CancellationAlwaysAlertsRegardlessOfThreshold(t *testing.T) {
	p, s, hub, cap := alertPoller(t)
	ctx := context.Background()
	owner := seedUser(t, s)
	if err := s.UpsertVerifiedEmail(ctx, owner, "owner@aerly.test"); err != nil {
		t.Fatalf("verify email: %v", err)
	}
	// Crank the owner's threshold way up: cancellation must still alert.
	if err := s.SetAlertPrefs(ctx, store.AlertPrefs{UserID: owner, InApp: true, Email: true, MinDelayMin: 600}); err != nil {
		t.Fatalf("set prefs: %v", err)
	}
	now := time.Now()
	f, err := mkPart(ctx, s, partSeed{
		Ident: "BA300", ScheduledOut: now.Add(time.Hour), ScheduledIn: now.Add(3 * time.Hour),
		OriginIATA: "LHR", DestIATA: "JFK",
	}, owner)
	if err != nil {
		t.Fatalf("mkPart: %v", err)
	}
	ch, unsub := hub.Subscribe(sse.Subscription{ViewerID: owner})
	defer unsub()

	prev := f
	setStatus(t, s, f.ID, "Cancelled")
	p.maybeAlert(ctx, prev, f.ID, true)

	got := drainAlerts(t, ch)
	if len(got) != 1 || got[0].Kind != "cancelled" {
		t.Fatalf("expected 1 cancelled alert, got %+v", got)
	}
	if cap.count() != 1 {
		t.Fatalf("expected 1 cancellation email, got %d", cap.count())
	}
	// The email names the route and both times so a traveller with several
	// flights booked can tell which one this is (issue #144).
	for _, want := range []string{
		"Flight from London Heathrow (LHR) to John F. Kennedy International (JFK)",
		"departing " + timing.Full(timing.Block{At: f.ScheduledOut, TZ: "Europe/London", Place: "London"}, ""),
		"arriving " + timing.Full(timing.Block{At: f.ScheduledIn, TZ: "America/New_York", Place: "New York"}, ""),
	} {
		if !strings.Contains(cap.sent[0], want) {
			t.Errorf("cancellation email missing %q:\n%s", want, cap.sent[0])
		}
	}
}

func TestAlert_ViewerWithoutOptInGetsNothing(t *testing.T) {
	p, s, hub, cap := alertPoller(t)
	ctx := context.Background()
	owner := seedUser(t, s)
	viewer := seedUser(t, s)
	if err := s.UpsertVerifiedEmail(ctx, viewer, "viewer@aerly.test"); err != nil {
		t.Fatalf("verify email: %v", err)
	}
	now := time.Now()
	f, err := mkPart(ctx, s, partSeed{
		Ident: "BA400", ScheduledOut: now.Add(time.Hour), ScheduledIn: now.Add(3 * time.Hour),
		OriginIATA: "LHR", DestIATA: "JFK",
	}, owner)
	if err != nil {
		t.Fatalf("mkPart: %v", err)
	}
	// viewer is a trip member but NOT a passenger and did NOT opt in.
	tp, err := s.TrackerPartRow(ctx, f.ID)
	if err != nil {
		t.Fatalf("tracker row: %v", err)
	}
	if _, err := s.Pool().Exec(ctx,
		`INSERT INTO trip_members (trip_id, user_id, role) VALUES ($1, $2, 'viewer')`,
		tp.TripID, viewer); err != nil {
		t.Fatalf("add viewer: %v", err)
	}

	ch, unsub := hub.Subscribe(sse.Subscription{ViewerID: viewer})
	defer unsub()

	prev := f
	setStatus(t, s, f.ID, "Cancelled")
	p.maybeAlert(ctx, prev, f.ID, true)

	if got := drainAlerts(t, ch); len(got) != 0 {
		t.Fatalf("non-opted-in viewer got %d in-app alerts", len(got))
	}
	// The only verified email is the viewer's; owner has none → no email at all.
	if cap.count() != 0 {
		t.Fatalf("non-opted-in viewer got email, count=%d", cap.count())
	}

	// After opt-in, the viewer DOES get alerted on the next (distinct) change.
	if err := s.AddPlanAlertOptin(ctx, tp.PlanID, viewer); err != nil {
		t.Fatalf("opt in: %v", err)
	}
	prev2, err := s.FlightPartByID(ctx, f.ID)
	if err != nil {
		t.Fatalf("refetch: %v", err)
	}
	setStatus(t, s, f.ID, "Diverted")
	p.maybeAlert(ctx, prev2, f.ID, true)

	got := drainAlerts(t, ch)
	if len(got) != 1 || got[0].Kind != "diverted" {
		t.Fatalf("opted-in viewer expected 1 diverted alert, got %+v", got)
	}
	if cap.count() != 1 {
		t.Fatalf("opted-in viewer expected 1 email, got %d", cap.count())
	}
}

func TestAlert_DedupeSuppressesRepeatOfSameChange(t *testing.T) {
	p, s, hub, cap := alertPoller(t)
	ctx := context.Background()
	owner := seedUser(t, s)
	if err := s.UpsertVerifiedEmail(ctx, owner, "owner@aerly.test"); err != nil {
		t.Fatalf("verify email: %v", err)
	}
	now := time.Now()
	f, err := mkPart(ctx, s, partSeed{
		Ident: "BA500", ScheduledOut: now.Add(time.Hour), ScheduledIn: now.Add(3 * time.Hour),
		OriginIATA: "LHR", DestIATA: "JFK",
	}, owner)
	if err != nil {
		t.Fatalf("mkPart: %v", err)
	}
	ch, unsub := hub.Subscribe(sse.Subscription{ViewerID: owner})
	defer unsub()

	// First tick: a 45-minute delay alerts.
	prev := f
	setEstimatedOut(t, s, f.ID, f.ScheduledOut.Add(45*time.Minute))
	p.maybeAlert(ctx, prev, f.ID, true)
	if got := drainAlerts(t, ch); len(got) != 1 {
		t.Fatalf("first delay: expected 1 alert, got %d", len(got))
	}
	if cap.count() != 1 {
		t.Fatalf("first delay: expected 1 email, got %d", cap.count())
	}

	// Second tick: same 45-minute delay still present. The pre-state now also
	// carries the delay, and the dedupe signature is unchanged → no re-alert.
	prev2, err := s.FlightPartByID(ctx, f.ID)
	if err != nil {
		t.Fatalf("refetch: %v", err)
	}
	p.maybeAlert(ctx, prev2, f.ID, true)
	if got := drainAlerts(t, ch); len(got) != 0 {
		t.Fatalf("repeat delay: expected no alert, got %d", len(got))
	}
	if cap.count() != 1 {
		t.Fatalf("repeat delay: expected still 1 email, got %d", cap.count())
	}
}

// TestAlert_TerminalOnlyAlertsOnRealChange: a terminal first being filled in
// is not a change and stays silent, a known terminal moving to a different one
// alerts once the next tick confirms it, and the same terminal on the tick
// after that does not re-alert.
func TestAlert_TerminalOnlyAlertsOnRealChange(t *testing.T) {
	p, s, hub, cap := alertPoller(t)
	ctx := context.Background()
	owner := seedUser(t, s)
	if err := s.UpsertVerifiedEmail(ctx, owner, "owner@aerly.test"); err != nil {
		t.Fatalf("verify email: %v", err)
	}
	now := time.Now()
	f, err := mkPart(ctx, s, partSeed{
		Ident: "BA600", ScheduledOut: now.Add(time.Hour), ScheduledIn: now.Add(3 * time.Hour),
		OriginIATA: "LHR", DestIATA: "JFK",
	}, owner)
	if err != nil {
		t.Fatalf("mkPart: %v", err)
	}
	ch, unsub := hub.Subscribe(sse.Subscription{ViewerID: owner})
	defer unsub()

	setTerminal := func(term string) {
		t.Helper()
		if _, err := s.Pool().Exec(ctx,
			`UPDATE flight_details SET origin_terminal = $2 WHERE plan_part_id = $1`, f.ID, term); err != nil {
			t.Fatalf("set terminal: %v", err)
		}
	}
	// First tick: the departure terminal is filled in for the first time →
	// no alert, in-app or email.
	prev := f
	setTerminal("5")
	p.maybeAlert(ctx, prev, f.ID, true)
	if got := drainAlerts(t, ch); len(got) != 0 {
		t.Fatalf("first terminal: expected no alert, got %+v", got)
	}
	if cap.count() != 0 {
		t.Fatalf("first terminal: expected no email, got %d", cap.count())
	}

	// Second tick: terminal 5 → 3 is a real change, but unconfirmed → silent.
	prev, err = s.FlightPartByID(ctx, f.ID)
	if err != nil {
		t.Fatalf("refetch: %v", err)
	}
	setTerminal("3")
	p.maybeAlert(ctx, prev, f.ID, true)
	if got := drainAlerts(t, ch); len(got) != 0 {
		t.Fatalf("unconfirmed terminal: expected no alert, got %+v", got)
	}

	// Third tick: terminal 3 reported again → confirmed → one terminal alert,
	// even though the stored pre-state already carries terminal 3.
	prev, err = s.FlightPartByID(ctx, f.ID)
	if err != nil {
		t.Fatalf("refetch: %v", err)
	}
	p.maybeAlert(ctx, prev, f.ID, true)
	got := drainAlerts(t, ch)
	if len(got) != 1 || got[0].Kind != "terminal" || !strings.Contains(got[0].Message, "now departs terminal 3") {
		t.Fatalf("terminal move: expected 1 terminal alert, got %+v", got)
	}

	// Fourth tick: same terminal still present → no re-alert.
	prev, err = s.FlightPartByID(ctx, f.ID)
	if err != nil {
		t.Fatalf("refetch: %v", err)
	}
	p.maybeAlert(ctx, prev, f.ID, true)
	if got := drainAlerts(t, ch); len(got) != 0 {
		t.Fatalf("repeat terminal: expected no alert, got %d", len(got))
	}
}

// gateAlertHarness sets up a poller whose resolver assigns a departure gate,
// plus an owner with a verified email and gate alerts enabled. Returns the
// owner so the caller seeds a flight at whatever pre-departure offset it needs.
func gateAlertHarness(t *testing.T) (*Poller, *store.Store, *sse.Hub, *captureMailer, int64) {
	t.Helper()
	p, s, hub, cap := alertPoller(t)
	p.Resolver = &fakeResolver{rf: &providers.ResolvedFlight{
		Ident: "BA286", OriginIATA: "LHR", DestIATA: "SFO", OriginGate: "B32",
	}}
	ctx := context.Background()
	owner := seedUser(t, s)
	if err := s.UpsertVerifiedEmail(ctx, owner, "owner@aerly.test"); err != nil {
		t.Fatalf("verify email: %v", err)
	}
	if err := s.SetAlertPrefs(ctx, store.AlertPrefs{UserID: owner, InApp: true, Email: true, MinDelayMin: 600}); err != nil {
		t.Fatalf("set prefs: %v", err)
	}
	return p, s, hub, cap, owner
}

// TestTickAlertsOnGateAssignedInActiveWindow: a flight already inside the 30-min
// tracking window whose resolver introduces a gate must alert (+ email). Guards
// the prev-snapshot timing in refresh(): prev must be captured BEFORE the
// resolve that sets the gate, or there's no delta to alert on.
func TestTickAlertsOnGateAssignedInActiveWindow(t *testing.T) {
	p, s, hub, cap, owner := gateAlertHarness(t)
	ctx := context.Background()
	now := time.Now()
	// Departs in 20 min → within the active window; no gate / airframe yet.
	if _, err := mkPart(ctx, s, partSeed{
		Ident: "BA286", ScheduledOut: now.Add(20 * time.Minute), ScheduledIn: now.Add(3 * time.Hour),
	}, owner); err != nil {
		t.Fatalf("mkPart: %v", err)
	}
	ch, unsub := hub.Subscribe(sse.Subscription{ViewerID: owner})
	defer unsub()

	p.tick(ctx)

	got := drainAlerts(t, ch)
	if len(got) != 1 || got[0].Kind != "gate_assigned" {
		t.Fatalf("expected 1 gate_assigned alert from the active-window resolve, got %+v", got)
	}
	if cap.count() != 1 {
		t.Fatalf("expected 1 gate-change email, got %d", cap.count())
	}
}

// TestTickAlertsOnGateAssignedAheadOfDeparture: a gate the resolver supplies
// during the pre-departure metadata pass (30min–12h out) must also alert (+
// email) — refreshMetadata previously set the gate silently, so Magnus's gate
// landed with no notification.
func TestTickAlertsOnGateAssignedAheadOfDeparture(t *testing.T) {
	p, s, hub, cap, owner := gateAlertHarness(t)
	ctx := context.Background()
	now := time.Now()
	// Departs in 2h → outside the active window, inside the 12h metadata band.
	if _, err := mkPart(ctx, s, partSeed{
		Ident: "BA286", ScheduledOut: now.Add(2 * time.Hour), ScheduledIn: now.Add(5 * time.Hour),
	}, owner); err != nil {
		t.Fatalf("mkPart: %v", err)
	}
	ch, unsub := hub.Subscribe(sse.Subscription{ViewerID: owner})
	defer unsub()

	p.tick(ctx)

	got := drainAlerts(t, ch)
	if len(got) != 1 || got[0].Kind != "gate_assigned" {
		t.Fatalf("expected 1 gate_assigned alert from the metadata pass, got %+v", got)
	}
	if cap.count() != 1 {
		t.Fatalf("expected 1 gate-change email, got %d", cap.count())
	}
}

func TestAlert_GateChangeAlwaysAlertsRegardlessOfThreshold(t *testing.T) {
	p, s, hub, cap := alertPoller(t)
	ctx := context.Background()
	owner := seedUser(t, s)
	if err := s.UpsertVerifiedEmail(ctx, owner, "owner@aerly.test"); err != nil {
		t.Fatalf("verify email: %v", err)
	}
	// Crank the delay threshold way up: a gate change must still alert.
	if err := s.SetAlertPrefs(ctx, store.AlertPrefs{UserID: owner, InApp: true, Email: true, MinDelayMin: 600}); err != nil {
		t.Fatalf("set prefs: %v", err)
	}
	now := time.Now()
	f, err := mkPart(ctx, s, partSeed{
		Ident: "BA286", ScheduledOut: now.Add(time.Hour), ScheduledIn: now.Add(3 * time.Hour),
		OriginIATA: "LHR", DestIATA: "SFO",
	}, owner)
	if err != nil {
		t.Fatalf("mkPart: %v", err)
	}
	ch, unsub := hub.Subscribe(sse.Subscription{ViewerID: owner})
	defer unsub()

	// A gate already on file, so the move below is a change, not a first
	// assignment.
	setOriginGate(t, s, f.ID, "B30")
	prev, err := s.FlightPartByID(ctx, f.ID)
	if err != nil {
		t.Fatalf("refetch: %v", err)
	}
	setOriginGate(t, s, f.ID, "B32")
	p.maybeAlert(ctx, prev, f.ID, true)

	got := drainAlerts(t, ch)
	if len(got) != 1 || got[0].Kind != "gate" {
		t.Fatalf("expected 1 gate alert, got %+v", got)
	}
	if !strings.Contains(got[0].Message, "B32") || !strings.HasPrefix(got[0].Message, "Departure gate change: ") {
		t.Fatalf("gate message missing detail: %q", got[0].Message)
	}
	if cap.count() != 1 {
		t.Fatalf("expected 1 gate-change email, got %d", cap.count())
	}
}

// A newly-published arrival baggage belt fires an in-app + email alert, exactly
// like a gate change.
func TestAlert_BeltChangeNotifies(t *testing.T) {
	p, s, hub, cap := alertPoller(t)
	ctx := context.Background()
	owner := seedUser(t, s)
	if err := s.UpsertVerifiedEmail(ctx, owner, "owner@aerly.test"); err != nil {
		t.Fatalf("verify email: %v", err)
	}
	// In-app + email on; crank the delay threshold so only the belt can alert.
	if err := s.SetAlertPrefs(ctx, store.AlertPrefs{UserID: owner, InApp: true, Email: true, MinDelayMin: 600}); err != nil {
		t.Fatalf("set prefs: %v", err)
	}
	now := time.Now()
	f, err := mkPart(ctx, s, partSeed{
		Ident: "BA286", ScheduledOut: now.Add(time.Hour), ScheduledIn: now.Add(3 * time.Hour),
		OriginIATA: "LHR", DestIATA: "SFO",
	}, owner)
	if err != nil {
		t.Fatalf("mkPart: %v", err)
	}
	ch, unsub := hub.Subscribe(sse.Subscription{ViewerID: owner})
	defer unsub()

	prev := f // no belt yet
	setDestBelt(t, s, f.ID, "34")
	p.maybeAlert(ctx, prev, f.ID, true)

	got := drainAlerts(t, ch)
	if len(got) != 1 || got[0].Kind != "belt" {
		t.Fatalf("expected 1 belt alert, got %+v", got)
	}
	if !strings.Contains(got[0].Message, "34") || !strings.Contains(got[0].Message, "Baggage belt") {
		t.Fatalf("belt message missing detail: %q", got[0].Message)
	}
	if cap.count() != 1 {
		t.Fatalf("expected 1 belt-change email, got %d", cap.count())
	}

	// Same belt on the next tick must not re-alert (dedupe signature).
	prev2, err := s.FlightPartByID(ctx, f.ID)
	if err != nil {
		t.Fatalf("refetch: %v", err)
	}
	p.maybeAlert(ctx, prev2, f.ID, true)
	if extra := drainAlerts(t, ch); len(extra) != 0 {
		t.Fatalf("same belt re-alerted: %+v", extra)
	}
}

// A traveller who has said they have no checked bags on the trip gets no belt
// alert (issue #180), whilst another traveller on the same flight still does.
func TestAlert_BeltSkipsNoCheckedBags(t *testing.T) {
	p, s, hub, cap := alertPoller(t)
	ctx := context.Background()
	owner := seedUser(t, s)
	pax := seedUser(t, s)
	for _, u := range []int64{owner, pax} {
		if err := s.SetAlertPrefs(ctx, store.AlertPrefs{UserID: u, InApp: true, Email: true, MinDelayMin: 600}); err != nil {
			t.Fatalf("set prefs: %v", err)
		}
	}
	if err := s.UpsertVerifiedEmail(ctx, owner, "owner@aerly.test"); err != nil {
		t.Fatalf("verify email: %v", err)
	}
	now := time.Now()
	f, err := mkPart(ctx, s, partSeed{
		Ident: "BA286", ScheduledOut: now.Add(time.Hour), ScheduledIn: now.Add(3 * time.Hour),
		OriginIATA: "LHR", DestIATA: "SFO",
	}, owner)
	if err != nil {
		t.Fatalf("mkPart: %v", err)
	}
	var planID, tripID int64
	if err := s.Pool().QueryRow(ctx,
		`SELECT p.id, p.trip_id FROM plans p JOIN plan_parts pp ON pp.plan_id = p.id WHERE pp.id = $1`,
		f.ID).Scan(&planID, &tripID); err != nil {
		t.Fatalf("plan/trip: %v", err)
	}
	if _, err := s.Pool().Exec(ctx, `INSERT INTO plan_passengers (plan_id, user_id) VALUES ($1, $2)`, planID, pax); err != nil {
		t.Fatalf("add pax: %v", err)
	}
	if err := s.SetTripNoCheckedBags(ctx, tripID, owner); err != nil {
		t.Fatalf("set no checked bags: %v", err)
	}
	ownerCh, unsubOwner := hub.Subscribe(sse.Subscription{ViewerID: owner})
	defer unsubOwner()
	paxCh, unsubPax := hub.Subscribe(sse.Subscription{ViewerID: pax})
	defer unsubPax()

	prev := f
	setDestBelt(t, s, f.ID, "34")
	p.maybeAlert(ctx, prev, f.ID, true)

	if got := drainAlerts(t, ownerCh); len(got) != 0 {
		t.Fatalf("owner with no checked bags got %+v", got)
	}
	if cap.count() != 0 {
		t.Fatalf("owner with no checked bags was emailed %d times", cap.count())
	}
	if got := drainAlerts(t, paxCh); len(got) != 1 || got[0].Kind != "belt" {
		t.Fatalf("passenger expected 1 belt alert, got %+v", got)
	}
}

// When a gate and a belt are first published on the SAME tick, gate wins: the
// changeKind precedence (gate before belt) means the single alert leads with
// the gate. This locks that ordering against silent drift.
func TestAlert_GateBeforeBeltOnSameTick(t *testing.T) {
	p, s, hub, cap := alertPoller(t)
	ctx := context.Background()
	owner := seedUser(t, s)
	if err := s.UpsertVerifiedEmail(ctx, owner, "owner@aerly.test"); err != nil {
		t.Fatalf("verify email: %v", err)
	}
	// Crank the delay threshold so only gate/belt can alert.
	if err := s.SetAlertPrefs(ctx, store.AlertPrefs{UserID: owner, InApp: true, Email: true, MinDelayMin: 600}); err != nil {
		t.Fatalf("set prefs: %v", err)
	}
	now := time.Now()
	f, err := mkPart(ctx, s, partSeed{
		Ident: "BA286", ScheduledOut: now.Add(time.Hour), ScheduledIn: now.Add(3 * time.Hour),
		OriginIATA: "LHR", DestIATA: "SFO",
	}, owner)
	if err != nil {
		t.Fatalf("mkPart: %v", err)
	}
	ch, unsub := hub.Subscribe(sse.Subscription{ViewerID: owner})
	defer unsub()

	prev := f // neither gate nor belt yet
	setOriginGate(t, s, f.ID, "B32")
	setDestBelt(t, s, f.ID, "34")
	p.maybeAlert(ctx, prev, f.ID, true)

	got := drainAlerts(t, ch)
	if len(got) != 1 || got[0].Kind != "gate_assigned" {
		t.Fatalf("expected a single gate_assigned alert (gate wins over belt), got %+v", got)
	}
	if !strings.Contains(got[0].Message, "B32") {
		t.Fatalf("gate alert missing gate detail: %q", got[0].Message)
	}
	if cap.count() != 1 {
		t.Fatalf("expected 1 email, got %d", cap.count())
	}
}

func TestAlert_GateChangePersistsInboxRow(t *testing.T) {
	p, s, _, _ := alertPoller(t)
	ctx := context.Background()
	owner := seedUser(t, s)
	// In-app on; crank the delay threshold so only the gate change can alert.
	if err := s.SetAlertPrefs(ctx, store.AlertPrefs{UserID: owner, InApp: true, Email: false, MinDelayMin: 600}); err != nil {
		t.Fatalf("set prefs: %v", err)
	}
	now := time.Now()
	f, err := mkPart(ctx, s, partSeed{
		Ident: "BA286", ScheduledOut: now.Add(time.Hour), ScheduledIn: now.Add(3 * time.Hour),
		OriginIATA: "LHR", DestIATA: "JFK",
	}, owner)
	if err != nil {
		t.Fatalf("mkPart: %v", err)
	}

	prev := f // no gate yet
	setOriginGate(t, s, f.ID, "B32")
	p.maybeAlert(ctx, prev, f.ID, true)

	rows, err := s.ListFlightAlerts(ctx, owner, 50)
	if err != nil || len(rows) != 1 {
		t.Fatalf("ListFlightAlerts = %d, %v", len(rows), err)
	}
	if rows[0].Kind != "gate_assigned" || rows[0].PlanPartID != f.ID {
		t.Errorf("persisted alert wrong: %+v", rows[0])
	}
	if !strings.Contains(rows[0].Message, "B32") {
		t.Errorf("message missing gate: %q", rows[0].Message)
	}
}

// A terminal reassignment surfaced near departure raises a terminal alert.
func TestAlertOnTerminalChange(t *testing.T) {
	tr := &mockTracker{}
	p, s, _ := newPoller(t, tr, time.Minute)
	ctx := context.Background()
	uid := seedUser(t, s)
	if err := s.UpsertVerifiedEmail(ctx, uid, "owner@aerly.test"); err != nil {
		t.Fatalf("verify email: %v", err)
	}
	if err := s.SetAlertPrefs(ctx, store.AlertPrefs{UserID: uid, InApp: true, Email: true, MinDelayMin: 600}); err != nil {
		t.Fatalf("set prefs: %v", err)
	}
	cap := &captureMailer{}
	p.MailFromAddress = "alerts@aerly.test"
	p.SendmailPath = "/bin/true"
	p.PublicURL = "http://localhost:8080"
	p.SendAlertEmail = cap.send

	now := time.Now()
	// 6h out, already confirmed with terminal "5"; provider now reports "3".
	f, err := mkPart(ctx, s, partSeed{
		Ident: "BA286", ScheduledOut: now.Add(6 * time.Hour), ScheduledIn: now.Add(8 * time.Hour),
		OriginIATA: "LHR", DestIATA: "JFK",
	}, uid)
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	// Seed a known prior terminal and confirm the flight so the schedule path is
	// inert and the only delta is the terminal.
	if _, err := s.Pool().Exec(ctx,
		`UPDATE flight_details SET origin_terminal = '5', resolved = true WHERE plan_part_id = $1`, f.ID); err != nil {
		t.Fatalf("seed terminal: %v", err)
	}
	p.Resolver = &fakeResolver{rf: &providers.ResolvedFlight{
		Ident: "BA286", OriginIATA: "LHR", DestIATA: "JFK", OriginTerminal: "3",
	}}

	hub := p.Hub
	ch, unsub := hub.Subscribe(sse.Subscription{ViewerID: uid})
	defer unsub()

	// The first tick sees the change but holds it for confirmation.
	p.tick(ctx)
	if got := drainAlerts(t, ch); len(got) != 0 {
		t.Fatalf("unconfirmed terminal: expected no alert, got %+v", got)
	}

	// The second tick reports terminal 3 again, which confirms it. Clear the
	// cadence stamps so the metadata pass re-resolves straight away.
	if _, err := s.Pool().Exec(ctx,
		`UPDATE flight_details SET last_polled_at = NULL, last_resolved_at = NULL WHERE plan_part_id = $1`, f.ID); err != nil {
		t.Fatalf("clear cadence stamps: %v", err)
	}
	p.tick(ctx)
	got := drainAlerts(t, ch)
	if len(got) != 1 || got[0].Kind != "terminal" {
		t.Fatalf("expected 1 terminal alert, got %+v", got)
	}
	if cap.count() != 1 {
		t.Fatalf("expected 1 terminal-change email, got %d", cap.count())
	}
}

func TestAlert_SameGateDoesNotReAlert(t *testing.T) {
	p, s, hub, cap := alertPoller(t)
	ctx := context.Background()
	owner := seedUser(t, s)
	if err := s.UpsertVerifiedEmail(ctx, owner, "owner@aerly.test"); err != nil {
		t.Fatalf("verify email: %v", err)
	}
	now := time.Now()
	f, err := mkPart(ctx, s, partSeed{
		Ident: "BA286", ScheduledOut: now.Add(time.Hour), ScheduledIn: now.Add(3 * time.Hour),
		OriginIATA: "LHR", DestIATA: "SFO",
	}, owner)
	if err != nil {
		t.Fatalf("mkPart: %v", err)
	}
	ch, unsub := hub.Subscribe(sse.Subscription{ViewerID: owner})
	defer unsub()

	// First tick: gate assigned → alert.
	prev := f
	setOriginGate(t, s, f.ID, "B32")
	p.maybeAlert(ctx, prev, f.ID, true)
	if got := drainAlerts(t, ch); len(got) != 1 || got[0].Kind != "gate_assigned" {
		t.Fatalf("first gate: expected 1 gate_assigned alert, got %+v", got)
	}
	if cap.count() != 1 {
		t.Fatalf("first gate: expected 1 email, got %d", cap.count())
	}

	// Second tick: gate unchanged (still B32). Dedupe signature unchanged →
	// no re-alert.
	prev2, err := s.FlightPartByID(ctx, f.ID)
	if err != nil {
		t.Fatalf("refetch: %v", err)
	}
	p.maybeAlert(ctx, prev2, f.ID, true)
	if got := drainAlerts(t, ch); len(got) != 0 {
		t.Fatalf("same gate: expected no re-alert, got %d", len(got))
	}
	if cap.count() != 1 {
		t.Fatalf("same gate: expected still 1 email, got %d", cap.count())
	}

	// Third tick: gate moves to a NEW value → alerts again.
	prev3, err := s.FlightPartByID(ctx, f.ID)
	if err != nil {
		t.Fatalf("refetch: %v", err)
	}
	setOriginGate(t, s, f.ID, "B40")
	p.maybeAlert(ctx, prev3, f.ID, true)
	if got := drainAlerts(t, ch); len(got) != 1 || got[0].Kind != "gate" {
		t.Fatalf("new gate: expected 1 gate re-alert, got %+v", got)
	}
}

// TestResolveClearsWithdrawnEstimateWithoutAlerting: a provider that stops
// sending an estimate it sent earlier has the estimate cleared from the row,
// and the clearing is not announced as a delay.
func TestResolveClearsWithdrawnEstimateWithoutAlerting(t *testing.T) {
	p, s, hub, cap := alertPoller(t)
	ctx := context.Background()
	owner := seedUser(t, s)
	now := time.Now()
	f, err := mkPart(ctx, s, partSeed{
		Ident: "XX100", ScheduledOut: now.Add(time.Hour), ScheduledIn: now.Add(3 * time.Hour),
		OriginIATA: "LHR", DestIATA: "JFK",
	}, owner)
	if err != nil {
		t.Fatalf("mkPart: %v", err)
	}
	ch, unsub := hub.Subscribe(sse.Subscription{ViewerID: owner})
	defer unsub()

	est := f.ScheduledOut.Add(45 * time.Minute).UTC().Truncate(time.Second)
	res := &fakeResolver{rf: &providers.ResolvedFlight{
		Ident: "XX100", OriginIATA: "LHR", DestIATA: "JFK", EstimatedOut: &est,
	}}
	p.Resolver = res

	if _, err := p.resolveAndUpdate(ctx, f, now); err != nil {
		t.Fatalf("first resolve: %v", err)
	}
	p.maybeAlert(ctx, f, f.ID, true)
	if got := drainAlerts(t, ch); len(got) != 1 {
		t.Fatalf("the published delay should alert once, got %d", len(got))
	}
	delayed, _ := s.FlightPartByID(ctx, f.ID)
	if delayed.EstimatedOut == nil {
		t.Fatal("the first resolve should have stored the estimate")
	}
	emails := cap.count()

	// The provider drops the estimate; the next resolve must clear it.
	res.rf = &providers.ResolvedFlight{Ident: "XX100", OriginIATA: "LHR", DestIATA: "JFK"}
	if _, err := p.resolveAndUpdate(ctx, delayed, now.Add(time.Minute)); err != nil {
		t.Fatalf("second resolve: %v", err)
	}
	cleared, _ := s.FlightPartByID(ctx, f.ID)
	if cleared.EstimatedOut != nil {
		t.Errorf("a withdrawn estimate should be cleared, got %v", cleared.EstimatedOut)
	}

	p.maybeAlert(ctx, delayed, f.ID, true)
	if got := drainAlerts(t, ch); len(got) != 0 {
		t.Errorf("clearing an estimate must not raise an alert, got %d", len(got))
	}
	if cap.count() != emails {
		t.Errorf("clearing an estimate must not send email, got %d new", cap.count()-emails)
	}
}

// TestResolveWarnsOnImpossibleArrivalEstimate: a provider arrival estimate at
// or before the departure is logged as dropped after the resolve.
func TestResolveWarnsOnImpossibleArrivalEstimate(t *testing.T) {
	p, s, _, _ := alertPoller(t)
	ctx := context.Background()
	owner := seedUser(t, s)
	now := time.Now()
	f, err := mkPart(ctx, s, partSeed{
		Ident: "XX100", ScheduledOut: now.Add(time.Hour), ScheduledIn: now.Add(3 * time.Hour),
		OriginIATA: "LHR", DestIATA: "JFK",
	}, owner)
	if err != nil {
		t.Fatalf("mkPart: %v", err)
	}
	var buf bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	defer slog.SetDefault(old)

	bad := f.ScheduledOut.Add(-30 * time.Minute).UTC().Truncate(time.Second)
	p.Resolver = &fakeResolver{rf: &providers.ResolvedFlight{
		Ident: "XX100", OriginIATA: "LHR", DestIATA: "JFK", EstimatedIn: &bad,
	}}
	if _, err := p.resolveAndUpdate(ctx, f, now); err != nil {
		t.Fatalf("resolve: %v", err)
	}
	if !strings.Contains(buf.String(), "poller: dropped impossible arrival estimate") {
		t.Errorf("no warning logged:\n%s", buf.String())
	}

	// A sensible estimate is not warned about.
	buf.Reset()
	good := f.ScheduledIn.Add(10 * time.Minute).UTC().Truncate(time.Second)
	p.Resolver = &fakeResolver{rf: &providers.ResolvedFlight{
		Ident: "XX100", OriginIATA: "LHR", DestIATA: "JFK", EstimatedIn: &good,
	}}
	if _, err := p.resolveAndUpdate(ctx, f, now); err != nil {
		t.Fatalf("resolve: %v", err)
	}
	if strings.Contains(buf.String(), "dropped impossible") {
		t.Errorf("a sensible estimate was warned about:\n%s", buf.String())
	}
}

// TestAlert_FlappingEstimateAlertsOnce: a provider that withdraws its
// departure estimate and later restores the same one has not changed the
// delay, so the delay is announced once, whether or not another alert was
// stamped whilst the estimate was missing. A restored estimate with a
// deeper delay alerts; a shallower one does not, as without the withdrawal.
func TestAlert_FlappingEstimateAlertsOnce(t *testing.T) {
	cases := []struct {
		name        string
		gateWhilst  bool
		restoredMin int
		wantDelays  int
	}{
		{"restored without an intervening alert", false, 40, 1},
		{"restored after a gate alert", true, 40, 1},
		{"restored with a deeper delay after a gate alert", true, 70, 2},
		{"restored with a shallower delay", false, 20, 1},
		{"restored with a shallower delay after a gate alert", true, 20, 1},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			p, s, hub, _ := alertPoller(t)
			ctx := context.Background()
			owner := seedUser(t, s)
			now := time.Now()
			f, err := mkPart(ctx, s, partSeed{
				Ident: "XX100", ScheduledOut: now.Add(2 * time.Hour), ScheduledIn: now.Add(4 * time.Hour),
				OriginIATA: "LHR", DestIATA: "JFK",
			}, owner)
			if err != nil {
				t.Fatalf("mkPart: %v", err)
			}
			ch, unsub := hub.Subscribe(sse.Subscription{ViewerID: owner})
			defer unsub()
			delays := 0
			poll := func(change func()) {
				t.Helper()
				prev, err := s.FlightPartByID(ctx, f.ID)
				if err != nil {
					t.Fatalf("refetch: %v", err)
				}
				change()
				p.maybeAlert(ctx, prev, f.ID, true)
				for _, a := range drainAlerts(t, ch) {
					if a.Kind == "delayed" {
						delays++
					}
				}
			}

			poll(func() { setEstimatedOut(t, s, f.ID, f.ScheduledOut.Add(40*time.Minute)) })
			poll(func() {
				if err := s.RefreshFlightPartDeparture(ctx, f.ID, nil, nil); err != nil {
					t.Fatalf("withdraw estimate: %v", err)
				}
				if tc.gateWhilst {
					setOriginGate(t, s, f.ID, "A1")
				}
			})
			poll(func() {
				setEstimatedOut(t, s, f.ID, f.ScheduledOut.Add(time.Duration(tc.restoredMin)*time.Minute))
			})
			if delays != tc.wantDelays {
				t.Errorf("delay alerts = %d, want %d", delays, tc.wantDelays)
			}
		})
	}
}

// TestSignatureCarryingDelay pins the carry rule: a state with no published
// delay takes the last alerted delay from the stored signature, and a state
// with a delay, or a cancellation, ignores it.
func TestSignatureCarryingDelay(t *testing.T) {
	cases := []struct {
		name string
		st   alertState
		last string
		want string
	}{
		{"no delay carries the last one", alertState{originGate: "A1"}, "delay:40", "delay:40|ogate:A1"},
		{"no delay and nothing to carry", alertState{originGate: "A1"}, "ogate:B2", "ogate:A1"},
		{"a malformed delay is not carried", alertState{originGate: "A1"}, "delay:x|ogate:A1", "ogate:A1"},
		{"a published delay wins", alertState{hasDelay: true, delayMin: 70}, "delay:40", "delay:70"},
		{"a cancellation keys on status", alertState{status: "Cancelled", terminalDV: true}, "delay:40", "status:Cancelled"},
	}
	for _, tc := range cases {
		if got := signatureCarryingDelay(tc.st, tc.last); got != tc.want {
			t.Errorf("%s: got %q, want %q", tc.name, got, tc.want)
		}
	}
}

// A floating flight's timetable is wall-clock digits, so a real estimate
// cannot be measured against it: the snapshot reports no delay at all.
func TestSnapshot_FloatingDepartureHasNoDelay(t *testing.T) {
	out := time.Date(2026, 6, 3, 10, 0, 0, 0, time.UTC)
	est := out.Add(-5 * time.Hour)
	f := &store.Flight{Status: "Scheduled", ScheduledOut: out, EstimatedOut: &est, StartTZSource: "floating"}
	if st := snapshot(f); st.hasDelay {
		t.Errorf("floating departure with an estimate reported a delay: %+v", st)
	}
}

// TestAlert_FloatingFlightWithEstimateSendsNoDelayAlert: a floating flight has
// no airport zone, so its scheduled_out digits are not an instant; an estimate
// the provider quotes as one must not be taken for a delay.
func TestAlert_FloatingFlightWithEstimateSendsNoDelayAlert(t *testing.T) {
	p, s, hub, cap := alertPoller(t)
	ctx := context.Background()
	owner := seedUser(t, s)
	if err := s.UpsertVerifiedEmail(ctx, owner, "owner@aerly.test"); err != nil {
		t.Fatalf("verify email: %v", err)
	}
	now := time.Now()
	f, err := mkPart(ctx, s, partSeed{
		Ident: "XX100", ScheduledOut: now.Add(time.Hour), ScheduledIn: now.Add(3 * time.Hour),
		OriginIATA: "LHR", DestIATA: "JFK",
	}, owner)
	if err != nil {
		t.Fatalf("mkPart: %v", err)
	}
	if _, err := s.Pool().Exec(ctx,
		`UPDATE plan_parts SET start_tz = '', start_tz_source = 'floating' WHERE id = $1`, f.ID); err != nil {
		t.Fatalf("make floating: %v", err)
	}
	ch, unsub := hub.Subscribe(sse.Subscription{ViewerID: owner})
	defer unsub()

	prev, err := s.FlightPartByID(ctx, f.ID)
	if err != nil {
		t.Fatalf("reload: %v", err)
	}
	// An hour after the digits: a delay if they were an instant, which they are not.
	setEstimatedOut(t, s, f.ID, f.ScheduledOut.Add(time.Hour))
	p.maybeAlert(ctx, prev, f.ID, true)

	if got := drainAlerts(t, ch); len(got) != 0 {
		t.Fatalf("expected no in-app alert, got %d", len(got))
	}
	if cap.count() != 0 {
		t.Fatalf("expected no email, got %d", cap.count())
	}
}

// Every kind but a delay bypasses the recipient's delay threshold, including
// the arrival-gate kinds split out for issue #176.
func TestAlwaysAlerts(t *testing.T) {
	for _, kind := range []string{"cancelled", "diverted", "reinstated", "gate", "arrival_gate", "gate_assigned", "arrival_gate_assigned", "belt", "terminal"} {
		if !alwaysAlerts(kind) {
			t.Errorf("alwaysAlerts(%q) = false, want true", kind)
		}
	}
	if alwaysAlerts("delayed") {
		t.Error("alwaysAlerts(\"delayed\") = true, want false")
	}
}
