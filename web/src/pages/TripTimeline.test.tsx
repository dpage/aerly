import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

import type { ExternalEvent, Plan, PlanPart, Trip } from '../api/types';

// The "Show external plans" preference is a module-level singleton; mock it with
// a real useState seeded from `ext.initial` so the in-test toggle still works.
const ext = vi.hoisted(() => ({ initial: false }));
vi.mock('../lib/showExternalPlans', async () => {
  const react = await import('react');
  return {
    useShowExternalPlans: () => react.useState(ext.initial),
    showExternalPlansEnabled: () => ext.initial,
    setShowExternalPlans: vi.fn(),
  };
});

const state = {
  currentTrip: null as (Trip & { plans: Plan[] }) | null,
  me: null as { ride_services?: ('uber' | 'lyft')[] } | null,
  deletePlan: vi.fn(async () => {}),
  setError: vi.fn(),
  setNotice: vi.fn(),
  // Fields the child dialogs (PlanEditDialog/PlanPrivacyDialog/PlanAlertToggle)
  // pull off the store when they're opened from an expanded tile.
  // PlanEditDialog mounts PlanAttachments, which reads capabilities; off here.
  capabilities: { attachments_enabled: false },
  trips: [] as Trip[],
  users: [] as unknown[],
  listTrips: vi.fn(async () => {}),
  updatePlan: vi.fn(async () => {}),
  updatePlanPart: vi.fn(async () => {}),
  movePlan: vi.fn(async () => {}),
  linkPlans: vi.fn(async () => {}),
  splitPlanPart: vi.fn(async () => {}),
  setPlanVisibility: vi.fn(async () => {}),
  addPlanPassenger: vi.fn(async () => {}),
  removePlanPassenger: vi.fn(async () => {}),
  optInPlanAlerts: vi.fn(async () => {}),
  optOutPlanAlerts: vi.fn(async () => {}),
};

vi.mock('../state/store', () => ({
  useStore: (sel: (s: typeof state) => unknown) => sel(state),
}));

// AddToTripDialog pulls a large ingest-flow slice off the store; the timeline
// only needs to mount it when `open`, so stub it to a minimal dialog.
vi.mock('../components/AddToTripDialog', () => ({
  default: ({ open }: { open: boolean }) =>
    open ? <div role="dialog">Add to trip dialog</div> : null,
}));

// ExplorePanel pulls in map/POI fetching that's out of scope for the timeline;
// stub it down to something that exposes the initialCenter it was given, so we
// can assert the drawer is anchored to the right coordinates.
vi.mock('../components/ExplorePanel', () => ({
  default: ({
    initialCenter,
  }: {
    tripId: number;
    initialCenter?: { lat: number; lon: number; label?: string };
  }) => (
    <div data-testid="explore-panel">
      {initialCenter
        ? `${initialCenter.lat},${initialCenter.lon},${initialCenter.label ?? ''}`
        : ''}
    </div>
  ),
}));

import { api } from '../api/client';
import TripTimeline from './TripTimeline';
import { setViewerZone } from '../lib/time';
import { block, partBlocks } from '../test/blocks';

// The edit dialog's date/time picker, as a plain input (see the mock's notes).
vi.mock('@mui/x-date-pickers/DateTimePicker', () => import('../test/date-time-picker-mock'));

function part(over: Partial<PlanPart> = {}): PlanPart {
  const base: Partial<PlanPart> = {
    id: 1,
    plan_id: 1,
    type: 'flight',
    seq: 0,
    starts_at: '2026-10-12T09:00:00Z',
    start_tz: 'UTC',
    end_tz: 'UTC',
    start_label: 'LHR',
    end_label: 'LIS',
    status: 'planned',
    effective_at: '2026-10-12T09:00:00Z',
  };
  return { ...base, ...partBlocks(base, over), ...over } as PlanPart;
}

function plan(parts: PlanPart[], over: Partial<Plan> = {}): Plan {
  return {
    id: parts[0]?.plan_id ?? 1,
    trip_id: 1,
    type: parts[0]?.type ?? 'flight',
    title: 'Outbound',
    confirmation_ref: '',
    notes: '',
    source: '',
    passenger_ids: [],
    visibility: { mode: 'everyone', user_ids: [] },
    parts,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...over,
  };
}

function tripWith(plans: Plan[]): Trip & { plans: Plan[] } {
  return {
    id: 1,
    name: 'Lisbon',
    destination: 'Lisbon',
    my_role: 'owner',
    members: [],
    tags: [],
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    plans,
  };
}

function renderTimeline() {
  return render(
    <MemoryRouter>
      <TripTimeline />
    </MemoryRouter>,
  );
}

/** The block of the timeline belonging to one day: the element wrapping that
 * day's sticky header and the tiles filed under it. Lets a test say "this tile
 * is on that day" without depending on any tile's test id. */
function dayBlockFor(header: RegExp): HTMLElement {
  return screen.getByText(header).parentElement!;
}

beforeEach(() => {
  state.currentTrip = null;
  state.me = null;
  ext.initial = false;
  vi.clearAllMocks();
});

afterEach(() => {
  // Undo any api spy installed by the external-plans tests so the default
  // (fetch-less) behaviour returns for the rest of the suite.
  vi.restoreAllMocks();
});

function externalEvent(over: Partial<ExternalEvent> = {}): ExternalEvent {
  return {
    id: 100,
    feed_id: 1,
    feed_name: 'PGConf',
    title: 'Keynote',
    starts_at: '2026-10-12T08:00:00Z',
    all_day: false,
    ...over,
  };
}

describe('TripTimeline', () => {
  it('shows a loading state when no trip is loaded', () => {
    renderTimeline();
    expect(screen.getByText(/Loading/i)).toBeInTheDocument();
  });

  it('shows an empty state when the trip has no plans', () => {
    state.currentTrip = tripWith([]);
    renderTimeline();
    expect(screen.getByText(/Nothing on this trip yet/i)).toBeInTheDocument();
  });

  it('makes the empty-state "New plan" a clickable control', () => {
    state.currentTrip = tripWith([]);
    renderTimeline();
    expect(screen.getByRole('button', { name: /new plan/i })).toBeInTheDocument();
  });

  it('renders day headers and a card per part', () => {
    state.currentTrip = tripWith([
      plan([part({ id: 1, plan_id: 1, effective_at: '2026-10-12T09:00:00Z' })], {
        id: 1,
        title: 'Flight out',
      }),
    ]);
    renderTimeline();
    expect(screen.getByText(/Oct.*2026/)).toBeInTheDocument();
    expect(screen.getByText('Flight out')).toBeInTheDocument();
    expect(screen.getByTestId('part-card-1')).toBeInTheDocument();
  });

  it('drops dismissed parts', () => {
    state.currentTrip = tripWith([plan([part({ id: 1, dismissed_at: '2026-09-01T00:00:00Z' })])]);
    renderTimeline();
    expect(screen.getByText(/Nothing on this trip yet/i)).toBeInTheDocument();
  });

  it('marks a multi-part plan with a chip and ties the parts together', () => {
    state.currentTrip = tripWith([
      plan(
        [
          part({ id: 1, plan_id: 1, effective_at: '2026-10-12T09:00:00Z' }),
          part({
            id: 2,
            plan_id: 1,
            effective_at: '2026-10-18T09:00:00Z',
            start_label: 'LIS',
            end_label: 'LHR',
          }),
        ],
        { id: 1, title: 'Return flights' },
      ),
    ]);
    renderTimeline();
    // Both legs render and both carry the multi-part marker.
    expect(screen.getByTestId('part-card-1')).toBeInTheDocument();
    expect(screen.getByTestId('part-card-2')).toBeInTheDocument();
    expect(screen.getAllByText('multi-part')).toHaveLength(2);
  });

  it('titles each leg of a round trip by its own flight number', () => {
    // A round trip is one plan, and its title names only the outbound flight,
    // so titling both tiles from the plan captions the homebound leg with the
    // outbound's number, and a traveller reading the tile reports the wrong
    // flight.
    state.currentTrip = tripWith([
      plan(
        [
          part({
            id: 1,
            plan_id: 1,
            effective_at: '2026-08-19T08:05:00Z',
            flight: { ident: 'OS962' } as PlanPart['flight'],
          }),
          part({
            id: 2,
            plan_id: 1,
            effective_at: '2026-08-20T15:05:00Z',
            start_label: 'VIE',
            end_label: 'ARN',
            flight: { ident: 'OS967' } as PlanPart['flight'],
          }),
        ],
        { id: 1, title: 'OS962 ARN \u2194 VIE' },
      ),
    ]);
    renderTimeline();
    expect(within(screen.getByTestId('part-card-1')).getByText('OS962')).toBeInTheDocument();
    expect(within(screen.getByTestId('part-card-2')).getByText('OS967')).toBeInTheDocument();
    // The plan's round-trip title is gone from both tiles, not just relocated.
    expect(screen.queryByText(/ARN \u2194 VIE/)).not.toBeInTheDocument();
  });

  it('strikes the timetable through and shows the revised times beside it', () => {
    state.currentTrip = tripWith([
      plan(
        [
          part({
            id: 1,
            plan_id: 1,
            starts_at: '2026-08-20T15:05:00Z',
            ends_at: '2026-08-20T17:15:00Z',
            start_tz: 'UTC',
            end_tz: 'UTC',
            flight: {
              ident: 'OS967',
              scheduled_out: '2026-08-20T15:05:00Z',
              scheduled_in: '2026-08-20T17:15:00Z',
              estimated_out: '2026-08-20T17:00:00Z',
              estimated_in: '2026-08-20T19:00:00Z',
            } as PlanPart['flight'],
            start: block('2026-08-20T17:00:00Z', 'UTC', { kind: 'estimated', delay_min: 115 }),
            end: block('2026-08-20T19:00:00Z', 'UTC', { kind: 'estimated', delay_min: 105 }),
          }),
        ],
        { id: 1, title: 'OS967 VIE to ARN' },
      ),
    ]);
    renderTimeline();
    const tile = within(screen.getByTestId('part-card-1'));
    const scheduled = tile.getByText('15:05 UTC → 17:15 UTC');
    expect(scheduled).toHaveStyle({ textDecoration: 'line-through' });
    // Spoken output gets the distinction in words, since a line-through is
    // silent to a screen reader.
    expect(scheduled).toHaveAttribute('aria-label', 'Scheduled 15:05 UTC → 17:15 UTC');
    expect(tile.getByText('17:00 UTC → 19:00 UTC')).toHaveAttribute(
      'aria-label',
      'Now expected 17:00 UTC → 19:00 UTC',
    );
  });

  it('strikes the timetable through beside a delayed estimate', () => {
    const p = part({
      flight: { ident: 'XX100', scheduled_out: '2026-10-12T09:00:00Z' } as PlanPart['flight'],
      start: block('2026-10-12T09:30:00Z', 'UTC', { kind: 'estimated', delay_min: 30 }),
    });
    state.currentTrip = tripWith([plan([p])]);
    renderTimeline();
    expect(screen.getByLabelText('Scheduled 09:00 UTC')).toHaveStyle({
      textDecoration: 'line-through',
    });
    expect(screen.getByLabelText('Now expected 09:30 UTC')).toBeInTheDocument();
  });

  it('leaves an on-time flight showing its schedule once, unstruck', () => {
    state.currentTrip = tripWith([
      plan(
        [
          part({
            id: 1,
            plan_id: 1,
            starts_at: '2026-08-20T15:05:00Z',
            ends_at: '2026-08-20T17:15:00Z',
            start_tz: 'UTC',
            end_tz: 'UTC',
            flight: {
              ident: 'OS967',
              scheduled_out: '2026-08-20T15:05:00Z',
              scheduled_in: '2026-08-20T17:15:00Z',
              estimated_out: '2026-08-20T15:05:00Z',
            } as PlanPart['flight'],
          }),
        ],
        { id: 1, title: 'OS967 VIE to ARN' },
      ),
    ]);
    renderTimeline();
    const tile = within(screen.getByTestId('part-card-1'));
    const when = tile.getByText('15:05 UTC → 17:15 UTC · 2h 10m');
    expect(when).not.toHaveAttribute('aria-label');
  });

  it('puts the flight status on the collapsed tile, emboldened when it matters', () => {
    const withStatus = (status: string, extra: Record<string, string> = {}) =>
      part({
        id: 1,
        plan_id: 1,
        starts_at: '2026-08-20T15:05:00Z',
        ends_at: '2026-08-20T17:15:00Z',
        start_tz: 'UTC',
        end_tz: 'UTC',
        flight: {
          ident: 'OS967',
          scheduled_out: '2026-08-20T15:05:00Z',
          scheduled_in: '2026-08-20T17:15:00Z',
          flight_status: status,
          ...extra,
        } as PlanPart['flight'],
        ...(extra.estimated_out
          ? { start: block(extra.estimated_out, 'UTC', { kind: 'estimated', delay_min: 115 }) }
          : {}),
      });

    // A cancellation is the most important thing a tile can say, and it must
    // say it without being expanded first.
    state.currentTrip = tripWith([plan([withStatus('Cancelled')], { id: 1, title: 'OS967' })]);
    const { unmount } = renderTimeline();
    expect(within(screen.getByTestId('part-card-1')).getByText('Cancelled')).toHaveStyle({
      fontWeight: '700',
    });
    unmount();

    // Held on stand under a delay: stored as Scheduled, read as Delayed.
    state.currentTrip = tripWith([
      plan([withStatus('Scheduled', { estimated_out: '2026-08-20T17:00:00Z' })], {
        id: 1,
        title: 'OS967',
      }),
    ]);
    const second = renderTimeline();
    expect(within(screen.getByTestId('part-card-1')).getByText('Delayed')).toHaveStyle({
      fontWeight: '700',
    });
    second.unmount();

    // An unremarkable status is stated quietly rather than shouted.
    state.currentTrip = tripWith([plan([withStatus('Enroute')], { id: 1, title: 'OS967' })]);
    renderTimeline();
    expect(within(screen.getByTestId('part-card-1')).getByText('Enroute')).toHaveStyle({
      fontWeight: '400',
    });
  });

  it('keeps the plan title on a single-leg flight plan', () => {
    state.currentTrip = tripWith([
      plan([part({ id: 1, plan_id: 1, flight: { ident: 'BA286' } as PlanPart['flight'] })], {
        id: 1,
        title: 'Flight home for the wedding',
      }),
    ]);
    renderTimeline();
    expect(screen.getByText('Flight home for the wedding')).toBeInTheDocument();
  });

  it('renders a multi-night hotel as separate check-in and check-out tiles', () => {
    state.currentTrip = tripWith([
      plan(
        [
          part({
            id: 9,
            plan_id: 2,
            type: 'hotel',
            starts_at: '2026-10-12T15:00:00Z',
            effective_at: '2026-10-12T15:00:00Z',
            ends_at: '2026-10-15T10:00:00Z',
            start_label: 'Hotel Lisboa',
            end_label: '',
          }),
        ],
        { id: 2, type: 'hotel', title: 'Hotel Lisboa' },
      ),
    ]);
    renderTimeline();
    // One tile on the check-in day, one on the check-out day — not a single band.
    expect(screen.getByTestId('part-card-9-first')).toBeInTheDocument();
    expect(screen.getByTestId('part-card-9-last')).toBeInTheDocument();
    expect(screen.getByText(/Check in/)).toBeInTheDocument();
    expect(screen.getByText(/Check out/)).toBeInTheDocument();
    // Day headers for both the arrival and departure dates.
    expect(screen.getByText(/12 Oct 2026/)).toBeInTheDocument();
    expect(screen.getByText(/15 Oct 2026/)).toBeInTheDocument();
    // Both tiles carry the "N nights" chip that ties them as one stay (the hotel
    // equivalent of the flight "multi-part" badge).
    expect(
      within(screen.getByTestId('part-card-9-first')).getByText('3 nights'),
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId('part-card-9-last')).getByText('3 nights'),
    ).toBeInTheDocument();
  });

  it('uses the singular "1 night" chip for a one-night stay', () => {
    state.currentTrip = tripWith([
      plan(
        [
          part({
            id: 11,
            plan_id: 3,
            type: 'hotel',
            starts_at: '2026-10-12T15:00:00Z',
            effective_at: '2026-10-12T15:00:00Z',
            ends_at: '2026-10-13T10:00:00Z',
            start_label: 'Hotel Porto',
            end_label: '',
          }),
        ],
        { id: 3, type: 'hotel', title: 'Hotel Porto' },
      ),
    ]);
    renderTimeline();
    expect(
      within(screen.getByTestId('part-card-11-first')).getByText('1 night'),
    ).toBeInTheDocument();
  });

  // The rendered contract for a multi-night stay, asserted through the copy a
  // traveller actually reads rather than through test ids, so that the same
  // test holds either side of generalising banding beyond hotels. A stay is the
  // commonest thing on a timeline, and this is what it has always looked like.
  it('renders a multi-night stay as a check-in tile and a check-out tile on their own days', () => {
    state.currentTrip = tripWith([
      plan(
        [
          part({
            id: 9,
            plan_id: 2,
            type: 'hotel',
            starts_at: '2026-10-12T15:00:00Z',
            effective_at: '2026-10-12T15:00:00Z',
            ends_at: '2026-10-15T10:00:00Z',
            start_label: 'Hotel Lisboa',
            end_label: '',
          }),
        ],
        { id: 2, type: 'hotel', title: 'Hotel Lisboa' },
      ),
    ]);
    renderTimeline();
    // The two captions, in full: the opening time on one tile and the closing
    // time on the other, each in its own local zone.
    const checkIn = screen.getByText('Check in · 15:00 UTC');
    const checkOut = screen.getByText('Check out · 10:00 UTC');
    // Each tile sits under its own day header: opening on the 12th, closing on
    // the 15th, with nothing on the nights in between.
    expect(dayBlockFor(/12 Oct 2026/)).toContainElement(checkIn);
    expect(dayBlockFor(/15 Oct 2026/)).toContainElement(checkOut);
    expect(screen.queryByText(/13 Oct 2026/)).not.toBeInTheDocument();
    expect(screen.queryByText(/14 Oct 2026/)).not.toBeInTheDocument();
    // Both tiles carry the stay-length chip that ties them to one booking.
    expect(screen.getAllByText('3 nights')).toHaveLength(2);
  });

  it('renders a multi-day car hire as a pickup tile and a return tile', () => {
    state.currentTrip = tripWith([
      plan(
        [
          part({
            id: 12,
            plan_id: 4,
            type: 'vehicle_hire',
            starts_at: '2026-09-09T15:30:00Z',
            effective_at: '2026-09-09T15:30:00Z',
            ends_at: '2026-09-11T14:00:00Z',
            start_label: 'Geneva Airport',
            end_label: 'Lyon Part-Dieu',
          }),
        ],
        { id: 4, type: 'vehicle_hire', title: 'Hire car' },
      ),
    ]);
    renderTimeline();
    const pickup = screen.getByText('Pickup · 15:30 UTC');
    const dropoff = screen.getByText('Return · 14:00 UTC');
    expect(dayBlockFor(/9 Sept 2026/)).toContainElement(pickup);
    expect(dayBlockFor(/11 Sept 2026/)).toContainElement(dropoff);
    // A car is hired by the day, not by the night, so the span chip counts days.
    expect(screen.getAllByText('2 days')).toHaveLength(2);
    expect(screen.queryByText('2 nights')).not.toBeInTheDocument();
  });

  it('renders a long-stay parking booking as a Park tile and a Collect tile', () => {
    state.currentTrip = tripWith([
      plan(
        [
          part({
            id: 13,
            plan_id: 5,
            type: 'parking',
            starts_at: '2026-09-09T05:00:00Z',
            effective_at: '2026-09-09T05:00:00Z',
            ends_at: '2026-09-16T20:00:00Z',
            start_label: 'Test Long Stay 2',
            end_label: '',
          }),
        ],
        { id: 5, type: 'parking', title: 'Test airport parking' },
      ),
    ]);
    renderTimeline();
    const park = screen.getByText('Park · 05:00 UTC');
    const collect = screen.getByText('Collect · 20:00 UTC');
    expect(dayBlockFor(/9 Sept 2026/)).toContainElement(park);
    expect(dayBlockFor(/16 Sept 2026/)).toContainElement(collect);
    // Car parks charge by the day, so the span chip counts days, as for a hire.
    expect(screen.getAllByText('8 days')).toHaveLength(2);
  });

  it("shows the DROP-OFF place and address on a one-way hire's Return tile, not the pickup ones", () => {
    // A one-way hire is collected in one city and dropped in another; the
    // Return tile must point the traveller at the drop-off depot, not repeat
    // the pickup one (the same defect commit 9e10a99 fixed on the PDF side).
    state.currentTrip = tripWith([
      plan(
        [
          part({
            id: 12,
            plan_id: 4,
            type: 'vehicle_hire',
            starts_at: '2026-09-09T15:30:00Z',
            effective_at: '2026-09-09T15:30:00Z',
            ends_at: '2026-09-11T14:00:00Z',
            start_label: 'Geneva Airport',
            end_label: 'Lyon Part-Dieu',
            start_address: '1 Rue de Genève, Geneva',
            end_address: '5 Place Charles Béraudier, Lyon',
          }),
        ],
        { id: 4, type: 'vehicle_hire', title: 'Hire car' },
      ),
    ]);
    renderTimeline();
    const pickupTile = screen.getByTestId('part-card-12-first');
    const returnTile = screen.getByTestId('part-card-12-last');
    expect(pickupTile).toHaveTextContent('Geneva Airport');
    expect(pickupTile).toHaveTextContent('1 Rue de Genève, Geneva');
    expect(returnTile).toHaveTextContent('Lyon Part-Dieu');
    expect(returnTile).toHaveTextContent('5 Place Charles Béraudier, Lyon');
    // The Return tile must not carry the pickup's address or label at all.
    expect(returnTile).not.toHaveTextContent('1 Rue de Genève, Geneva');
    expect(returnTile).not.toHaveTextContent('Geneva Airport');
  });

  it("falls back to the pickup place on a hire's Return tile when no distinct drop-off was captured", () => {
    // The common case: a round-trip hire with only a start label/address. The
    // Return tile still needs to show *something*, so it falls back to the
    // start rather than rendering blank.
    state.currentTrip = tripWith([
      plan(
        [
          part({
            id: 13,
            plan_id: 5,
            type: 'vehicle_hire',
            starts_at: '2026-09-09T15:30:00Z',
            effective_at: '2026-09-09T15:30:00Z',
            ends_at: '2026-09-11T14:00:00Z',
            start_label: 'Geneva Airport',
            end_label: '',
            start_address: '1 Rue de Genève, Geneva',
            end_address: '',
          }),
        ],
        { id: 5, type: 'vehicle_hire', title: 'Hire car' },
      ),
    ]);
    renderTimeline();
    const returnTile = screen.getByTestId('part-card-13-last');
    expect(returnTile).toHaveTextContent('Geneva Airport');
    expect(returnTile).toHaveTextContent('1 Rue de Genève, Geneva');
  });

  it("keeps a multi-night hotel's check-in and check-out tiles showing the same property, unchanged by the hire fix", () => {
    // Guards against the vehicle_hire banded-address fix (bandEdgeField)
    // regressing hotel rendering, which the golden tests elsewhere in this
    // repo also protect.
    state.currentTrip = tripWith([
      plan(
        [
          part({
            id: 9,
            plan_id: 2,
            type: 'hotel',
            starts_at: '2026-10-12T15:00:00Z',
            effective_at: '2026-10-12T15:00:00Z',
            ends_at: '2026-10-15T10:00:00Z',
            start_label: 'Hotel Lisboa',
            end_label: '',
            start_address: 'Rua Augusta 1, Lisbon',
            end_address: '',
          }),
        ],
        { id: 2, type: 'hotel', title: 'Hotel Lisboa' },
      ),
    ]);
    renderTimeline();
    const checkIn = screen.getByTestId('part-card-9-first');
    const checkOut = screen.getByTestId('part-card-9-last');
    expect(checkIn).toHaveTextContent('Rua Augusta 1, Lisbon');
    expect(checkOut).toHaveTextContent('Rua Augusta 1, Lisbon');
  });

  it('greys a cancelled (superseded old) part and tags it, not the replacement', () => {
    // On a rebooking the OLD part is stamped status='cancelled'; the NEW part
    // carries supersedes_id and stays full-colour. The greying/tag keys on the
    // cancelled status, so the OLD leg (id 3) is greyed+tagged and the NEW leg
    // (id 4, supersedes_id set, planned) is not.
    state.currentTrip = tripWith([
      plan(
        [
          part({ id: 3, status: 'cancelled', effective_at: '2026-10-12T09:00:00Z' }),
          part({
            id: 4,
            status: 'planned',
            supersedes_id: 3,
            effective_at: '2026-10-12T14:00:00Z',
          }),
        ],
        { id: 1 },
      ),
    ]);
    renderTimeline();
    expect(screen.getByText('cancelled')).toBeInTheDocument();
    // Only the cancelled part is greyed.
    const oldCard = screen.getByTestId('part-card-3');
    const newCard = screen.getByTestId('part-card-4');
    expect(oldCard).toHaveStyle({ opacity: '0.55' });
    expect(newCard).toHaveStyle({ opacity: '1' });
  });

  it('expands a tile inline (no modal) when tapped, and allows several open at once', async () => {
    state.currentTrip = tripWith([
      plan([part({ id: 1, plan_id: 1, effective_at: '2026-10-12T09:00:00Z' })], {
        id: 1,
        title: 'Outbound',
      }),
      plan([part({ id: 2, plan_id: 2, effective_at: '2026-10-18T09:00:00Z' })], {
        id: 2,
        title: 'Return',
      }),
    ]);
    renderTimeline();
    // Collapsed: the per-plan actions aren't mounted, and there's no modal.
    expect(screen.queryByRole('button', { name: /^Edit$/i })).not.toBeInTheDocument();
    await userEvent.click(screen.getByTestId('part-card-1'));
    await userEvent.click(screen.getByTestId('part-card-2'));
    // Both expanded at once → an Edit action per tile, and never a dialog.
    expect(screen.getAllByRole('button', { name: /^Edit$/i })).toHaveLength(2);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows part addresses on the collapsed tile, without expanding', () => {
    state.currentTrip = tripWith([
      plan(
        [
          part({
            id: 1,
            plan_id: 1,
            type: 'ground',
            start_label: 'Home',
            end_label: 'LHR T5',
            start_address: '12 Acacia Avenue, Reading',
            end_address: 'Heathrow Terminal 5',
          }),
        ],
        { id: 1, type: 'ground', title: "Kev's taxi" },
      ),
    ]);
    renderTimeline();
    const card = screen.getByTestId('part-card-1');
    // No click — the address is at-a-glance info on the collapsed tile.
    expect(card).toHaveTextContent('12 Acacia Avenue, Reading');
    expect(card).toHaveTextContent('Heathrow Terminal 5');
  });

  it('omits the collapsed address line when it adds nothing over the place label', () => {
    state.currentTrip = tripWith([
      // A flight carries only airport labels and no street address, so there is
      // no distinct address worth repeating under the route.
      plan([part({ id: 1, plan_id: 1, start_label: 'LHR', end_label: 'LIS' })], {
        id: 1,
        title: 'Flight out',
      }),
    ]);
    renderTimeline();
    const card = screen.getByTestId('part-card-1');
    expect(card).toHaveTextContent('LHR → LIS');
    // The route appears exactly once — no duplicate address line beneath it.
    expect(card.textContent?.match(/LHR/g) ?? []).toHaveLength(1);
  });

  it('surfaces privacy/passenger, edit and delete in the expanded tile (owner/editor)', async () => {
    state.currentTrip = tripWith([
      plan([part({ id: 1, plan_id: 1 })], { id: 1, title: 'Flight out' }),
    ]);
    renderTimeline();
    const card = screen.getByTestId('part-card-1');
    await userEvent.click(card);
    expect(within(card).getByRole('button', { name: /Sharing/i })).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: /^Edit$/i })).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: /^Move$/i })).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: /Delete/i })).toBeInTheDocument();
    // Owners receive alerts via their own prefs, so the per-plan opt-in is hidden.
    expect(within(card).queryByLabelText(/Notify me of changes/i)).not.toBeInTheDocument();
  });

  it('surfaces the per-plan alert opt-in to viewers, not the edit controls', async () => {
    state.currentTrip = {
      ...tripWith([plan([part({ id: 1, plan_id: 1 })], { id: 1, title: 'Flight out' })]),
      my_role: 'viewer',
    };
    renderTimeline();
    const card = screen.getByTestId('part-card-1');
    await userEvent.click(card);
    // The per-plan alert opt-in now lives in the Notifications dialog, which a
    // viewer can open (unlike the owner-only Edit/Sharing/Delete controls).
    await userEvent.click(within(card).getByRole('button', { name: /Notifications/i }));
    expect(screen.getByLabelText(/Notify me of changes/i)).toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: /Sharing/i })).not.toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: /^Edit$/i })).not.toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: /^Move$/i })).not.toBeInTheDocument();
    expect(within(card).queryByRole('button', { name: /Delete/i })).not.toBeInTheDocument();
    // Closing the dialog dismisses the controls again.
    await userEvent.click(screen.getByRole('button', { name: /close/i }));
    expect(screen.queryByLabelText(/Notify me of changes/i)).not.toBeInTheDocument();
  });

  it('opens the empty-state New plan dialog when the link is clicked', async () => {
    state.currentTrip = tripWith([]);
    renderTimeline();
    await userEvent.click(screen.getByRole('button', { name: /new plan/i }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('shows type-specific detail lines for each plan type when expanded', async () => {
    const cases: Array<{ p: Partial<PlanPart>; expect: RegExp[] }> = [
      {
        p: { id: 11, type: 'hotel', hotel: { room_type: 'Suite', phone: '+351 1' } },
        expect: [/Suite/, /\+351 1/],
      },
      {
        p: {
          id: 18,
          type: 'hotel',
          hotel: {
            property_name: 'Test Campsite',
            address: '',
            phone: '555-0100',
            room_type: 'Grass pitch',
            kind: 'Campsite',
          },
        },
        expect: [/Campsite · Grass pitch · 555-0100/],
      },
      {
        p: {
          id: 12,
          type: 'train',
          train: {
            operator: 'Eurostar',
            service_no: '9012',
            class: 'Standard',
            coach: '7',
            seat: '12A',
            platform: '4',
          },
        },
        expect: [/Eurostar/, /Coach 7/, /Seat 12A/, /Platform 4/],
      },
      {
        p: {
          id: 13,
          type: 'ground',
          ground: { provider: 'Addison Lee', vehicle: 'Saloon', phone: '020' },
        },
        expect: [/Addison Lee/, /Saloon/, /020/],
      },
      {
        p: {
          id: 19,
          type: 'vehicle_hire',
          vehicle_hire: {
            category: 'Compact',
            vehicle: 'VW Golf',
            transmission: 'Manual',
            fuel_policy: 'Full to full',
            mileage: 'Unlimited',
            excess_amount: 250,
            excess_currency: 'GBP',
            deposit_amount: 500,
            deposit_currency: 'GBP',
          },
        },
        expect: [
          /VW Golf/,
          /Compact/,
          /Manual/,
          /Full to full/,
          /Mileage: Unlimited/,
          /Excess: £250\.00/,
          /Deposit: £500\.00/,
        ],
      },
      {
        p: {
          id: 21,
          type: 'parking',
          parking: {
            car_park: 'Test Long Stay 2',
            operator: 'Test Parking Ltd',
            terminal: 'T9',
            bay: 'Zone C',
            entry_code: '0000',
            service: 'Meet and greet',
            registration: 'TE57 ABC',
          },
        },
        expect: [
          /Test Parking Ltd · Meet and greet · Terminal T9/,
          /Zone C · Entry code: 0000 · Reg: TE57 ABC/,
        ],
      },
      {
        p: { id: 14, type: 'dining', dining: { reservation_name: 'Page', phone: '555' } },
        expect: [/Reservation: Page/, /555/],
      },
      {
        p: { id: 15, type: 'excursion', excursion: { provider: 'GetYourGuide' } },
        expect: [/GetYourGuide/],
      },
      {
        p: {
          id: 17,
          type: 'ice_cream',
          ice_cream: { rating: 4, what_ordered: 'Pistachio cone' },
        },
        expect: [/★★★★☆/, /Pistachio cone/],
      },
      {
        p: {
          id: 16,
          type: 'flight',
          flight: {
            ident: 'TP123',
            callsign: '',
            scheduled_out: '',
            scheduled_in: '',
            origin_iata: 'LHR',
            dest_iata: 'LIS',
            flight_status: 'Scheduled',
          },
        },
        expect: [/TP123/, /Scheduled/],
      },
    ];
    for (const c of cases) {
      state.currentTrip = tripWith([
        plan([part({ plan_id: 1, ...(c.p as Partial<PlanPart>) })], {
          id: 1,
          type: (c.p.type as Plan['type']) ?? 'flight',
          title: 'Detail plan',
        }),
      ]);
      const { unmount } = renderTimeline();
      const card = screen.getByTestId(`part-card-${c.p.id}`);
      await userEvent.click(card);
      for (const re of c.expect) expect(card).toHaveTextContent(re);
      unmount();
    }
  });

  it('renders a genuine zero excess but omits an entirely unset deposit (vehicle_hire)', async () => {
    // Absent-vs-zero must survive into the timeline's own detail lines, not
    // just PartDetailBlock's: a nil deposit means "not stated" and must not
    // print, whilst a genuine £0 excess is a fact the renter needs to see.
    state.currentTrip = tripWith([
      plan(
        [
          part({
            id: 21,
            plan_id: 1,
            type: 'vehicle_hire',
            vehicle_hire: {
              category: 'Compact',
              vehicle: '',
              transmission: '',
              fuel_policy: '',
              mileage: '',
              excess_amount: 0,
              excess_currency: 'GBP',
            },
          }),
        ],
        { id: 1, type: 'vehicle_hire', title: 'Hire car' },
      ),
    ]);
    renderTimeline();
    const card = screen.getByTestId('part-card-21');
    await userEvent.click(card);
    expect(card).toHaveTextContent('Excess: £0.00');
    expect(card).not.toHaveTextContent(/Deposit/);
  });

  it('renders no detail lines when type-specific objects are absent', async () => {
    // Hotel/train/ground/dining/excursion parts whose nested objects are missing
    // exercise the `if (part.x)` false branches in partDetailLines.
    for (const type of [
      'hotel',
      'train',
      'ground',
      'dining',
      'excursion',
      'ice_cream',
      'parking',
    ] as const) {
      state.currentTrip = tripWith([
        plan([part({ id: 20, plan_id: 1, type })], { id: 1, type, title: 'Bare' }),
      ]);
      const { unmount } = renderTimeline();
      await userEvent.click(screen.getByTestId('part-card-20'));
      expect(screen.getByText('Bare')).toBeInTheDocument();
      unmount();
    }
  });

  it('opens the edit dialog from an expanded tile (owner)', async () => {
    state.currentTrip = tripWith([
      plan([part({ id: 1, plan_id: 1 })], { id: 1, title: 'Flight out' }),
    ]);
    renderTimeline();
    const card = screen.getByTestId('part-card-1');
    await userEvent.click(card);
    await userEvent.click(within(card).getByRole('button', { name: /^Edit$/i }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('opens the privacy dialog from an expanded tile (owner)', async () => {
    state.currentTrip = tripWith([
      plan([part({ id: 1, plan_id: 1 })], { id: 1, title: 'Flight out' }),
    ]);
    renderTimeline();
    const card = screen.getByTestId('part-card-1');
    await userEvent.click(card);
    await userEvent.click(within(card).getByRole('button', { name: /Sharing/i }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('opens the move dialog from an expanded tile (owner)', async () => {
    state.currentTrip = tripWith([
      plan([part({ id: 1, plan_id: 1 })], { id: 1, title: 'Flight out' }),
    ]);
    renderTimeline();
    const card = screen.getByTestId('part-card-1');
    await userEvent.click(card);
    await userEvent.click(within(card).getByRole('button', { name: /^Move$/i }));
    expect(screen.getByRole('heading', { name: /move plan/i })).toBeInTheDocument();
  });

  it('deletes a plan after confirmation', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    state.currentTrip = tripWith([
      plan([part({ id: 1, plan_id: 1 })], { id: 7, title: 'Flight out' }),
    ]);
    renderTimeline();
    const card = screen.getByTestId('part-card-1');
    await userEvent.click(card);
    await userEvent.click(within(card).getByRole('button', { name: /Delete/i }));
    expect(state.deletePlan).toHaveBeenCalledWith(7);
    confirmSpy.mockRestore();
  });

  it('does not delete when confirmation is cancelled', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    state.currentTrip = tripWith([
      plan([part({ id: 1, plan_id: 1 })], { id: 7, title: 'Flight out' }),
    ]);
    renderTimeline();
    const card = screen.getByTestId('part-card-1');
    await userEvent.click(card);
    await userEvent.click(within(card).getByRole('button', { name: /Delete/i }));
    expect(state.deletePlan).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it('surfaces an error when deletion fails', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    state.deletePlan.mockRejectedValueOnce(new Error('nope'));
    state.currentTrip = tripWith([
      plan([part({ id: 1, plan_id: 1 })], { id: 7, title: 'Flight out' }),
    ]);
    renderTimeline();
    const card = screen.getByTestId('part-card-1');
    await userEvent.click(card);
    await userEvent.click(within(card).getByRole('button', { name: /Delete/i }));
    await vi.waitFor(() => expect(state.setError).toHaveBeenCalledWith('nope'));
    confirmSpy.mockRestore();
  });

  it('shows a confirmed chip up front and the confirmation reference once expanded', async () => {
    state.currentTrip = tripWith([
      plan([part({ id: 1, plan_id: 1, status: 'confirmed' })], {
        id: 1,
        title: 'Flight out',
        confirmation_ref: 'XIIVFQ',
      }),
    ]);
    renderTimeline();
    const card = screen.getByTestId('part-card-1');
    // The status chip is essential and stays up front.
    expect(within(card).getByText('confirmed')).toBeInTheDocument();
    // The booking ref is admin detail — only in the expanded body.
    expect(card).not.toHaveTextContent('Ref: XIIVFQ');
    await userEvent.click(card);
    expect(card).toHaveTextContent('Ref: XIIVFQ');
  });

  it('keeps the ticket number up front but moves cost into the expanded body', async () => {
    state.currentTrip = tripWith([
      plan([part({ id: 1, plan_id: 1 })], {
        id: 1,
        title: 'Flight out',
        ticket_number: '1252300000001',
        cost_amount: 523.4,
        cost_currency: 'GBP',
      }),
    ]);
    renderTimeline();
    const card = screen.getByTestId('part-card-1');
    // Ticket is essential (needed to check in) and stays up front; cost does not.
    expect(card).toHaveTextContent('Ticket: 1252300000001');
    expect(card).not.toHaveTextContent('Cost: £523.40');
    await userEvent.click(card);
    expect(card).toHaveTextContent('Cost: £523.40');
  });

  it('shows the flight number up front on a flight tile', () => {
    state.currentTrip = tripWith([
      plan([part({ id: 1, plan_id: 1, flight: { ident: 'FR9226' } as PlanPart['flight'] })], {
        id: 1,
        title: 'Flight to Faro',
      }),
    ]);
    renderTimeline();
    // Visible without expanding — it's plan-essential.
    expect(screen.getByTestId('part-card-1')).toHaveTextContent('Flight: FR9226');
  });

  it('links a flight tile to Flightradar24 without opening the tile', async () => {
    state.currentTrip = tripWith([
      plan([part({ id: 1, plan_id: 1, flight: { ident: 'BA0117' } as PlanPart['flight'] })], {
        id: 1,
        title: 'Flight to New York',
        cost_amount: 1,
        cost_currency: 'GBP',
      }),
    ]);
    renderTimeline();
    const card = screen.getByTestId('part-card-1');
    const link = within(card).getByRole('link', { name: 'View on Flightradar24' });
    expect(link).toHaveAttribute('href', 'https://www.flightradar24.com/data/flights/ba117');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    // The tap goes to the link; the tile does not expand underneath it.
    await userEvent.click(link);
    expect(card).not.toHaveTextContent('Cost:');
  });

  it('links a callsign-only flight tile to the live map', () => {
    state.currentTrip = tripWith([
      plan(
        [
          part({
            id: 1,
            plan_id: 1,
            flight: { ident: '', callsign: 'THY1' } as PlanPart['flight'],
          }),
        ],
        { id: 1, title: 'Flight to Istanbul' },
      ),
    ]);
    renderTimeline();
    const card = screen.getByTestId('part-card-1');
    expect(card).not.toHaveTextContent('Flight:');
    expect(within(card).getByRole('link', { name: 'View on Flightradar24' })).toHaveAttribute(
      'href',
      'https://www.flightradar24.com/THY1',
    );
  });

  it('gives a non-flight tile no Flightradar24 link', () => {
    state.currentTrip = tripWith([
      plan([part({ id: 1, plan_id: 1, type: 'hotel' })], { id: 1, title: 'Hotel', type: 'hotel' }),
    ]);
    renderTimeline();
    expect(
      within(screen.getByTestId('part-card-1')).queryByRole('link', {
        name: 'View on Flightradar24',
      }),
    ).not.toBeInTheDocument();
  });

  it('shows the supplier and contact details with an open-in-new-tab website link', async () => {
    state.currentTrip = tripWith([
      plan([part({ id: 1, plan_id: 1 })], {
        id: 1,
        title: 'Flight out',
        supplier_name: 'British Airways',
        contact_email: 'help@ba.example',
        contact_phone: '+44 20 7946 0000',
        website: 'www.ba.example/manage',
      }),
    ]);
    renderTimeline();
    const card = screen.getByTestId('part-card-1');
    // Supplier shows in the header without expanding.
    expect(card).toHaveTextContent('Supplier: British Airways');
    // The contact links live in the expanded body.
    await userEvent.click(card);
    const email = within(card).getByRole('link', { name: /help@ba.example/ });
    expect(email).toHaveAttribute('href', 'mailto:help@ba.example');
    const phone = within(card).getByRole('link', { name: /\+44 20 7946 0000/ });
    expect(phone).toHaveAttribute('href', 'tel:+442079460000');
    const site = within(card).getByRole('link', { name: /www.ba.example\/manage/ });
    // A bare host is normalised to https:// and opened in a new tab.
    expect(site).toHaveAttribute('href', 'https://www.ba.example/manage');
    expect(site).toHaveAttribute('target', '_blank');
    expect(site).toHaveAttribute('rel', expect.stringContaining('noopener'));
  });

  it('marks a tile that has links and lists them once expanded', async () => {
    state.currentTrip = tripWith([
      plan([part({ id: 1, plan_id: 1 })], {
        id: 1,
        title: 'Two links',
        links: [
          { id: 1, title: 'E-ticket', url: 'https://example.com/ticket.pdf' },
          { id: 2, title: 'Boarding pass', url: 'https://example.com/pass.png' },
        ],
      }),
      plan([part({ id: 2, plan_id: 2 })], {
        id: 2,
        title: 'One link',
        links: [{ id: 3, title: 'Voucher', url: 'https://example.com/v.pdf' }],
      }),
      plan([part({ id: 3, plan_id: 3 })], { id: 3, title: 'No links', links: [] }),
    ]);
    renderTimeline();
    const card = screen.getByTestId('part-card-1');
    expect(within(card).getByRole('img', { name: '2 links' })).toHaveTextContent('2');
    expect(
      within(screen.getByTestId('part-card-2')).getByRole('img', { name: '1 link' }),
    ).not.toHaveTextContent('1');
    expect(within(screen.getByTestId('part-card-3')).queryByRole('img', { name: /link/ })).toBeNull();
    // The links themselves are only on the expanded tile.
    expect(within(card).queryByText('E-ticket')).toBeNull();
    await userEvent.click(card);
    expect(within(card).getByRole('link', { name: /E-ticket/ })).toHaveAttribute(
      'href',
      'https://example.com/ticket.pdf',
    );
    // An image opens in a dialog, and closing it leaves the tile expanded.
    await userEvent.click(within(card).getByRole('button', { name: /Boarding pass/ }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(card).getByRole('link', { name: /E-ticket/ })).toBeInTheDocument();
  });

  it('preserves an explicit https website but suppresses unsafe schemes', async () => {
    state.currentTrip = tripWith([
      plan([part({ id: 1, plan_id: 1 })], {
        id: 1,
        title: 'Safe',
        website: 'https://safe.example/path',
      }),
      plan([part({ id: 2, plan_id: 2 })], {
        id: 2,
        title: 'Unsafe',
        // A persisted javascript: URL must never render as a clickable link.
        website: 'javascript:alert(1)',
      }),
    ]);
    renderTimeline();
    const safe = screen.getByTestId('part-card-1');
    await userEvent.click(safe);
    expect(within(safe).getByRole('link', { name: /safe.example\/path/ })).toHaveAttribute(
      'href',
      'https://safe.example/path',
    );
    const unsafe = screen.getByTestId('part-card-2');
    await userEvent.click(unsafe);
    expect(within(unsafe).queryByRole('link', { name: /alert/ })).toBeNull();
    expect(unsafe).not.toHaveTextContent('Website:');
  });

  it('closes the edit dialog via its onClose callback', async () => {
    state.currentTrip = tripWith([
      plan([part({ id: 1, plan_id: 1 })], { id: 1, title: 'Flight out' }),
    ]);
    renderTimeline();
    const card = screen.getByTestId('part-card-1');
    await userEvent.click(card);
    await userEvent.click(within(card).getByRole('button', { name: /^Edit$/i }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('closes the privacy dialog via its onClose callback', async () => {
    state.currentTrip = tripWith([
      plan([part({ id: 1, plan_id: 1 })], { id: 1, title: 'Flight out' }),
    ]);
    renderTimeline();
    const card = screen.getByTestId('part-card-1');
    await userEvent.click(card);
    await userEvent.click(within(card).getByRole('button', { name: /Sharing/i }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('keeps a tile expanded when a click lands inside the expanded body', async () => {
    state.currentTrip = tripWith([
      plan([part({ id: 1, plan_id: 1, type: 'ground', start_address: '12 Acacia Avenue' })], {
        id: 1,
        type: 'ground',
        title: 'Taxi',
        notes: 'Ring on arrival',
      }),
    ]);
    renderTimeline();
    const card = screen.getByTestId('part-card-1');
    await userEvent.click(card);
    // Clicking the notes text (inside the expanded body) must not fold it back.
    await userEvent.click(screen.getByText('Ring on arrival'));
    expect(within(card).getByRole('button', { name: /^Edit$/i })).toBeInTheDocument();
  });

  it('shows the departure and arrival gates on a flight tile face', async () => {
    state.currentTrip = tripWith([
      plan(
        [
          part({
            id: 5,
            plan_id: 1,
            type: 'flight',
            flight: {
              ident: 'TP456',
              callsign: '',
              scheduled_out: '2026-10-12T09:00:00Z',
              scheduled_in: '2026-10-12T11:00:00Z',
              origin_iata: 'LHR',
              dest_iata: 'LIS',
              flight_status: 'Scheduled',
              origin_terminal: '5',
              origin_gate: 'B32',
              dest_gate: '32',
            },
          }),
        ],
        { id: 1, type: 'flight', title: 'Flight out' },
      ),
    ]);
    renderTimeline();
    expect(await screen.findByText('Departure gate: Terminal 5 · Gate B32')).toBeInTheDocument();
    expect(screen.getByText('Arrival gate: Gate 32')).toBeInTheDocument();
  });

  it('labels the departure and arrival gates as Unknown on a flight tile when neither terminal nor gate is known', async () => {
    state.currentTrip = tripWith([
      plan(
        [
          part({
            id: 5,
            plan_id: 1,
            type: 'flight',
            flight: {
              ident: 'TP456',
              callsign: '',
              scheduled_out: '2026-10-12T09:00:00Z',
              scheduled_in: '2026-10-12T11:00:00Z',
              origin_iata: 'LHR',
              dest_iata: 'LIS',
              flight_status: 'Scheduled',
              origin_terminal: '',
              origin_gate: '',
              dest_terminal: '',
              dest_gate: '',
            },
          }),
        ],
        { id: 1, type: 'flight', title: 'Flight out' },
      ),
    ]);
    renderTimeline();
    expect(await screen.findByText('Departure gate: Unknown')).toBeInTheDocument();
    expect(screen.getByText('Arrival gate: Unknown')).toBeInTheDocument();
  });

  it('shows a "Not on map" chip on a tile whose addressed part has no coordinates', () => {
    state.currentTrip = tripWith([
      plan(
        [
          part({
            id: 1,
            plan_id: 1,
            type: 'ground',
            start_label: 'Home',
            start_address: '12 Acacia Avenue, Reading',
            start_lat: undefined,
            start_lon: undefined,
          }),
        ],
        { id: 1, type: 'ground', title: 'Taxi' },
      ),
    ]);
    renderTimeline();
    expect(screen.getByText(/not on map/i)).toBeInTheDocument();
  });

  it('omits the "Not on map" chip once the addressed part is located', () => {
    state.currentTrip = tripWith([
      plan(
        [
          part({
            id: 1,
            plan_id: 1,
            type: 'ground',
            start_label: 'Home',
            start_address: '12 Acacia Avenue, Reading',
            start_lat: 51.45,
            start_lon: -0.97,
          }),
        ],
        { id: 1, type: 'ground', title: 'Taxi' },
      ),
    ]);
    renderTimeline();
    expect(screen.queryByText(/not on map/i)).toBeNull();
  });

  it('shows the arrival baggage belt on a flight tile face only once published', async () => {
    const flightLeg = (belt?: string) =>
      tripWith([
        plan(
          [
            part({
              id: 5,
              plan_id: 1,
              type: 'flight',
              flight: {
                ident: 'TP456',
                callsign: '',
                scheduled_out: '2026-10-12T09:00:00Z',
                scheduled_in: '2026-10-12T11:00:00Z',
                origin_iata: 'LHR',
                dest_iata: 'LIS',
                flight_status: 'Scheduled',
                ...(belt ? { dest_baggage_belt: belt } : {}),
              },
            }),
          ],
          { id: 1, type: 'flight', title: 'Flight out' },
        ),
      ]);

    // No belt yet → no belt line on the tile face.
    state.currentTrip = flightLeg();
    const { unmount } = renderTimeline();
    expect(await screen.findByText('Flight out')).toBeInTheDocument();
    expect(screen.queryByText(/Baggage belt:/)).not.toBeInTheDocument();
    unmount();

    // Belt published → it shows.
    state.currentTrip = flightLeg('34');
    renderTimeline();
    expect(await screen.findByText('Baggage belt: 34')).toBeInTheDocument();
  });

  describe('link bookings mode', () => {
    function twoFlights() {
      return tripWith([
        plan([part({ id: 1, plan_id: 1, starts_at: '2026-10-12T09:00:00Z' })], {
          id: 1,
          title: 'Outbound',
        }),
        plan([part({ id: 2, plan_id: 2, starts_at: '2026-10-20T09:00:00Z' })], {
          id: 2,
          title: 'Return',
        }),
      ]);
    }

    it('hides the "Link bookings" control for viewers', () => {
      const trip = twoFlights();
      trip.my_role = 'viewer';
      state.currentTrip = trip;
      renderTimeline();
      expect(screen.queryByRole('button', { name: /link bookings/i })).not.toBeInTheDocument();
    });

    it('links two selected same-type plans, earliest as primary', async () => {
      state.currentTrip = twoFlights();
      renderTimeline();
      await userEvent.click(screen.getByRole('button', { name: /link bookings/i }));

      await userEvent.click(screen.getByRole('checkbox', { name: /select outbound/i }));
      await userEvent.click(screen.getByRole('checkbox', { name: /select return/i }));

      const linkBtn = screen.getByRole('button', { name: /^link 2$/i });
      expect(linkBtn).toBeEnabled();
      await userEvent.click(linkBtn);
      // Primary is the earliest-starting plan (id 1); the later one folds in.
      expect(state.linkPlans).toHaveBeenCalledWith(1, [2]);
    });

    it('links two ground (transfer) plans of the same type', async () => {
      state.currentTrip = tripWith([
        plan([part({ id: 1, plan_id: 1, type: 'ground', starts_at: '2026-10-12T09:00:00Z' })], {
          id: 1,
          type: 'ground',
          title: 'Airport pickup',
        }),
        plan([part({ id: 2, plan_id: 2, type: 'ground', starts_at: '2026-10-20T09:00:00Z' })], {
          id: 2,
          type: 'ground',
          title: 'Airport drop-off',
        }),
      ]);
      renderTimeline();
      await userEvent.click(screen.getByRole('button', { name: /link bookings/i }));
      await userEvent.click(screen.getByRole('checkbox', { name: /select airport pickup/i }));
      await userEvent.click(screen.getByRole('checkbox', { name: /select airport drop-off/i }));
      const linkBtn = screen.getByRole('button', { name: /^link 2$/i });
      expect(linkBtn).toBeEnabled();
      await userEvent.click(linkBtn);
      expect(state.linkPlans).toHaveBeenCalledWith(1, [2]);
    });

    it('cancels link mode back to the "Link bookings" control', async () => {
      state.currentTrip = twoFlights();
      renderTimeline();
      await userEvent.click(screen.getByRole('button', { name: /link bookings/i }));
      expect(screen.getByRole('button', { name: /^cancel$/i })).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: /^cancel$/i }));
      expect(screen.getByRole('button', { name: /link bookings/i })).toBeInTheDocument();
    });

    it('surfaces link errors via setError', async () => {
      state.linkPlans.mockRejectedValueOnce(new Error('link boom'));
      state.currentTrip = twoFlights();
      renderTimeline();
      await userEvent.click(screen.getByRole('button', { name: /link bookings/i }));
      await userEvent.click(screen.getByRole('checkbox', { name: /select outbound/i }));
      await userEvent.click(screen.getByRole('checkbox', { name: /select return/i }));
      await userEvent.click(screen.getByRole('button', { name: /^link 2$/i }));
      expect(state.setError).toHaveBeenCalledWith('link boom');
    });

    it('stringifies a non-Error link rejection', async () => {
      state.linkPlans.mockRejectedValueOnce('plain boom');
      state.currentTrip = twoFlights();
      renderTimeline();
      await userEvent.click(screen.getByRole('button', { name: /link bookings/i }));
      await userEvent.click(screen.getByRole('checkbox', { name: /select outbound/i }));
      await userEvent.click(screen.getByRole('checkbox', { name: /select return/i }));
      await userEvent.click(screen.getByRole('button', { name: /^link 2$/i }));
      expect(state.setError).toHaveBeenCalledWith('plain boom');
    });

    it('toggles a selection off when its checkbox is clicked again', async () => {
      state.currentTrip = twoFlights();
      renderTimeline();
      await userEvent.click(screen.getByRole('button', { name: /link bookings/i }));
      const cb = screen.getByRole('checkbox', { name: /select outbound/i });
      await userEvent.click(cb); // select
      expect(screen.getByRole('button', { name: /^link 1$/i })).toBeInTheDocument();
      await userEvent.click(cb); // deselect
      expect(screen.getByRole('button', { name: /^link$/i })).toBeInTheDocument();
    });

    it('labels the checkbox by type when a plan has no title', async () => {
      state.currentTrip = tripWith([
        plan([part({ id: 1, plan_id: 1, type: 'flight', starts_at: '2026-10-12T09:00:00Z' })], {
          id: 1,
          type: 'flight',
          title: '',
        }),
        plan([part({ id: 2, plan_id: 2, type: 'flight', starts_at: '2026-10-20T09:00:00Z' })], {
          id: 2,
          type: 'flight',
          title: '',
        }),
      ]);
      renderTimeline();
      await userEvent.click(screen.getByRole('button', { name: /link bookings/i }));
      // Empty title → the accessible name falls back to the type label "Flight".
      expect(screen.getAllByRole('checkbox', { name: /select flight/i })).toHaveLength(2);
    });

    it('does not offer a checkbox for an ineligible (hotel) plan in link mode', async () => {
      state.currentTrip = tripWith([
        plan([part({ id: 1, plan_id: 1, type: 'flight', starts_at: '2026-10-12T09:00:00Z' })], {
          id: 1,
          type: 'flight',
          title: 'A flight',
        }),
        plan([part({ id: 2, plan_id: 2, type: 'flight', starts_at: '2026-10-20T09:00:00Z' })], {
          id: 2,
          type: 'flight',
          title: 'Another flight',
        }),
        plan(
          [
            part({
              id: 3,
              plan_id: 3,
              type: 'hotel',
              end_label: '',
              starts_at: '2026-10-13T15:00:00Z',
            }),
          ],
          { id: 3, type: 'hotel', title: 'A hotel' },
        ),
      ]);
      renderTimeline();
      await userEvent.click(screen.getByRole('button', { name: /link bookings/i }));
      // The two flights are selectable; the hotel is not.
      expect(screen.getAllByRole('checkbox')).toHaveLength(2);
      expect(screen.queryByRole('checkbox', { name: /select a hotel/i })).not.toBeInTheDocument();
      // Clicking the inert hotel card neither selects nor throws.
      await userEvent.click(screen.getByTestId('part-card-3'));
      expect(screen.getByRole('button', { name: /^link$/i })).toBeDisabled();
    });

    it('keeps Link disabled when the selection mixes types', async () => {
      state.currentTrip = tripWith([
        plan([part({ id: 1, plan_id: 1, type: 'flight', starts_at: '2026-10-12T09:00:00Z' })], {
          id: 1,
          type: 'flight',
          title: 'A flight',
        }),
        plan(
          [
            part({
              id: 2,
              plan_id: 2,
              type: 'train',
              end_label: 'PAR',
              starts_at: '2026-10-13T09:00:00Z',
            }),
          ],
          { id: 2, type: 'train', title: 'A train' },
        ),
      ]);
      renderTimeline();
      await userEvent.click(screen.getByRole('button', { name: /link bookings/i }));
      await userEvent.click(screen.getByRole('checkbox', { name: /select a flight/i }));
      await userEvent.click(screen.getByRole('checkbox', { name: /select a train/i }));
      expect(screen.getByRole('button', { name: /^link 2$/i })).toBeDisabled();
      expect(state.linkPlans).not.toHaveBeenCalled();
    });
  });

  describe('Explore nearby', () => {
    function hotelWith(over: Partial<PlanPart> = {}) {
      return tripWith([
        plan(
          [
            part({
              id: 30,
              plan_id: 3,
              type: 'hotel',
              start_label: 'Hotel Lisboa',
              end_label: '',
              start_lat: 51.5,
              start_lon: -0.12,
              ...over,
            }),
          ],
          { id: 3, type: 'hotel', title: 'Hotel Lisboa' },
        ),
      ]);
    }

    it('shows an "Explore nearby" button on a hotel tile with coordinates, and opens the drawer anchored to it', async () => {
      state.currentTrip = hotelWith();
      renderTimeline();
      const button = screen.getByRole('button', { name: /explore nearby/i });
      await userEvent.click(button);
      expect(screen.getByTestId('explore-panel')).toHaveTextContent('51.5');
    });

    it('does not toggle the card expanded state when the Explore button is clicked', async () => {
      state.currentTrip = hotelWith();
      renderTimeline();
      const card = screen.getByTestId('part-card-30');
      await userEvent.click(screen.getByRole('button', { name: /explore nearby/i }));
      // The expanded body (Edit action) never mounted — the click didn't
      // propagate up to the card's own onToggle.
      expect(within(card).queryByRole('button', { name: /^Edit$/i })).not.toBeInTheDocument();
    });

    it('hides the button on a hotel tile with no coordinates', () => {
      state.currentTrip = hotelWith({ start_lat: undefined, start_lon: undefined });
      renderTimeline();
      expect(screen.queryByRole('button', { name: /explore nearby/i })).not.toBeInTheDocument();
    });

    it('hides the button on a non-hotel tile, even with coordinates', () => {
      state.currentTrip = tripWith([
        plan(
          [
            part({
              id: 31,
              plan_id: 1,
              type: 'ground',
              start_label: 'Home',
              start_lat: 51.5,
              start_lon: -0.12,
            }),
          ],
          { id: 1, type: 'ground', title: 'Taxi' },
        ),
      ]);
      renderTimeline();
      expect(screen.queryByRole('button', { name: /explore nearby/i })).not.toBeInTheDocument();
    });

    it('closes the drawer and unmounts the panel via onClose', async () => {
      state.currentTrip = hotelWith();
      renderTimeline();
      await userEvent.click(screen.getByRole('button', { name: /explore nearby/i }));
      expect(screen.getByTestId('explore-panel')).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: /^close$/i }));
      await vi.waitFor(() => expect(screen.queryByTestId('explore-panel')).not.toBeInTheDocument());
    });
  });

  describe('Share', () => {
    it('shows a copy-to-clipboard button on every tile in a browser tab and copies the plan', async () => {
      const writeText = vi.fn(async () => {});
      vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
      state.currentTrip = tripWith([
        plan([part({ id: 1, plan_id: 1, start_label: 'LHR', end_label: 'LIS' })], {
          id: 1,
          title: 'Flight out',
        }),
      ]);
      renderTimeline();
      const button = screen.getByRole('button', { name: /copy plan to clipboard/i });
      await userEvent.click(button);
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(writeText.mock.calls[0][0]).toContain('Flight out');
      expect(writeText.mock.calls[0][0]).toContain('LHR → LIS');
      expect(state.setNotice).toHaveBeenCalledWith({
        message: 'Plan copied to clipboard',
        severity: 'success',
      });
      vi.unstubAllGlobals();
    });

    it('does not expand the card when the Share button is clicked', async () => {
      vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: vi.fn(async () => {}) } });
      state.currentTrip = tripWith([
        plan([part({ id: 1, plan_id: 1 })], { id: 1, title: 'Flight out' }),
      ]);
      renderTimeline();
      const card = screen.getByTestId('part-card-1');
      await userEvent.click(screen.getByRole('button', { name: /copy plan to clipboard/i }));
      expect(within(card).queryByRole('button', { name: /^Edit$/i })).not.toBeInTheDocument();
      vi.unstubAllGlobals();
    });

    it('surfaces an error when the copy fails', async () => {
      vi.stubGlobal('navigator', {
        ...navigator,
        clipboard: {
          writeText: vi.fn(async () => {
            throw new Error('denied');
          }),
        },
      });
      state.currentTrip = tripWith([
        plan([part({ id: 1, plan_id: 1 })], { id: 1, title: 'Flight out' }),
      ]);
      renderTimeline();
      await userEvent.click(screen.getByRole('button', { name: /copy plan to clipboard/i }));
      await vi.waitFor(() =>
        expect(state.setError).toHaveBeenCalledWith('Could not share this plan'),
      );
      vi.unstubAllGlobals();
    });
  });

  describe('Directions', () => {
    // Ride links are offered on phones and tablets only, so these tests run
    // as an iPhone unless they say otherwise.
    const desktopUa = navigator.userAgent;
    const setUserAgent = (ua: string) =>
      Object.defineProperty(navigator, 'userAgent', { configurable: true, value: ua });
    beforeEach(() => setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)'));
    afterEach(() => setUserAgent(desktopUa));

    it('leaves ride services out of the menu on a desktop', async () => {
      setUserAgent(desktopUa);
      state.me = { ride_services: ['uber', 'lyft'] };
      state.currentTrip = tripWith([
        plan(
          [part({ id: 1, plan_id: 1, start_lat: 48.11, start_lon: 16.57, start_label: 'VIE' })],
          {
            id: 1,
            title: 'Flight out',
          },
        ),
      ]);
      renderTimeline();
      await userEvent.click(
        within(screen.getByTestId('part-card-1')).getByRole('button', { name: /directions/i }),
      );
      expect(await screen.findByRole('menuitem', { name: /waze/i })).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: /uber|lyft/i })).not.toBeInTheDocument();
    });

    it('offers a Directions menu linking each maps app to the plan location', async () => {
      state.currentTrip = tripWith([
        plan(
          [part({ id: 1, plan_id: 1, start_lat: 48.11, start_lon: 16.57, start_label: 'VIE' })],
          {
            id: 1,
            title: 'Flight out',
          },
        ),
      ]);
      renderTimeline();
      const card = screen.getByTestId('part-card-1');
      await userEvent.click(within(card).getByRole('button', { name: /directions/i }));
      expect(await screen.findByRole('menuitem', { name: /apple maps/i })).toHaveAttribute(
        'href',
        'https://maps.apple.com/?daddr=48.11,16.57&dirflg=d',
      );
      expect(screen.getByRole('menuitem', { name: /google maps/i })).toHaveAttribute(
        'href',
        'https://www.google.com/maps/dir/?api=1&destination=48.11,16.57',
      );
      expect(screen.getByRole('menuitem', { name: /waze/i })).toHaveAttribute(
        'href',
        'https://waze.com/ul?ll=48.11,16.57&navigate=yes',
      );
      // Choosing an app closes the menu (and, being portalled, must not fold the
      // tile — the expanded Edit action never appears).
      await userEvent.click(screen.getByRole('menuitem', { name: /google maps/i }));
      await vi.waitFor(() =>
        expect(screen.queryByRole('menuitem', { name: /google maps/i })).not.toBeInTheDocument(),
      );
      expect(within(card).queryByRole('button', { name: /^Edit$/i })).not.toBeInTheDocument();
    });

    it('adds only the ride services the user opted in to', async () => {
      state.me = { ride_services: ['uber'] };
      state.currentTrip = tripWith([
        plan(
          [part({ id: 1, plan_id: 1, start_lat: 48.11, start_lon: 16.57, start_label: 'VIE' })],
          {
            id: 1,
            title: 'Flight out',
          },
        ),
      ]);
      renderTimeline();
      const card = screen.getByTestId('part-card-1');
      await userEvent.click(within(card).getByRole('button', { name: /directions/i }));
      const uber = await screen.findByRole('menuitem', { name: /uber/i });
      expect(uber.getAttribute('href')).toMatch(/^https:\/\/m\.uber\.com\/ul\/\?action=setPickup/);
      expect(screen.queryByRole('menuitem', { name: /lyft/i })).not.toBeInTheDocument();
    });

    it('opens the Lyft app link in place and Uber in a new tab', async () => {
      state.me = { ride_services: ['uber', 'lyft'] };
      state.currentTrip = tripWith([
        plan([part({ id: 1, plan_id: 1, start_lat: 48.11, start_lon: 16.57, start_label: 'VIE' })], {
          id: 1,
          title: 'Flight out',
        }),
      ]);
      renderTimeline();
      await userEvent.click(
        within(screen.getByTestId('part-card-1')).getByRole('button', { name: /directions/i }),
      );
      const lyft = await screen.findByRole('menuitem', { name: /lyft/i });
      expect(lyft.getAttribute('href')).toMatch(/^lyft:\/\/ridetype\?/);
      expect(lyft).not.toHaveAttribute('target');
      expect(screen.getByRole('menuitem', { name: /uber/i })).toHaveAttribute('target', '_blank');
    });

    it("routes a one-way hire's Return tile to the drop-off, not the pickup", async () => {
      state.me = { ride_services: ['uber'] };
      state.currentTrip = tripWith([
        plan(
          [
            part({
              id: 12,
              plan_id: 4,
              type: 'vehicle_hire',
              starts_at: '2026-09-09T15:30:00Z',
              effective_at: '2026-09-09T15:30:00Z',
              ends_at: '2026-09-11T14:00:00Z',
              start_label: 'Geneva Airport',
              end_label: 'Lyon Part-Dieu',
              start_lat: 46.23,
              start_lon: 6.1,
              end_lat: 45.76,
              end_lon: 4.86,
            }),
          ],
          { id: 4, type: 'vehicle_hire', title: 'Hire car' },
        ),
      ]);
      renderTimeline();
      const returnTile = screen.getByTestId('part-card-12-last');
      await userEvent.click(within(returnTile).getByRole('button', { name: /directions/i }));
      expect(await screen.findByRole('menuitem', { name: /google maps/i })).toHaveAttribute(
        'href',
        'https://www.google.com/maps/dir/?api=1&destination=45.76,4.86',
      );
      expect(screen.getByRole('menuitem', { name: /uber/i }).getAttribute('href')).toContain(
        'dropoff%5Blatitude%5D=45.76',
      );
    });

    it('offers only the maps apps the user has not turned off', async () => {
      state.me = { hidden_map_services: ['apple', 'waze'] };
      state.currentTrip = tripWith([
        plan([part({ id: 1, plan_id: 1, start_lat: 48.11, start_lon: 16.57, start_label: 'VIE' })], {
          id: 1,
          title: 'Flight out',
        }),
      ]);
      renderTimeline();
      await userEvent.click(
        within(screen.getByTestId('part-card-1')).getByRole('button', { name: /directions/i }),
      );
      await screen.findByRole('menuitem', { name: /google maps/i });
      expect(screen.queryByRole('menuitem', { name: /apple maps|waze/i })).not.toBeInTheDocument();
    });

    it('drops the Directions button when no maps app or ride service is left', async () => {
      state.me = { hidden_map_services: ['apple', 'google', 'waze'] };
      state.currentTrip = tripWith([
        plan([part({ id: 1, plan_id: 1, start_lat: 48.11, start_lon: 16.57, start_label: 'VIE' })], {
          id: 1,
          title: 'Flight out',
        }),
      ]);
      renderTimeline();
      const card = screen.getByTestId('part-card-1');
      expect(within(card).queryByRole('button', { name: /directions/i })).not.toBeInTheDocument();
    });

    it('keeps the menu for ride services alone, without a divider', async () => {
      state.me = { hidden_map_services: ['apple', 'google', 'waze'], ride_services: ['uber'] };
      state.currentTrip = tripWith([
        plan([part({ id: 1, plan_id: 1, start_lat: 48.11, start_lon: 16.57, start_label: 'VIE' })], {
          id: 1,
          title: 'Flight out',
        }),
      ]);
      renderTimeline();
      await userEvent.click(
        within(screen.getByTestId('part-card-1')).getByRole('button', { name: /directions/i }),
      );
      const menu = await screen.findByRole('menu');
      expect(within(menu).getAllByRole('menuitem')).toHaveLength(1);
      expect(within(menu).queryByRole('separator')).not.toBeInTheDocument();
    });

    it('leaves ride services out when the plan has no coordinates', async () => {
      state.me = { ride_services: ['uber', 'lyft'] };
      state.currentTrip = tripWith([
        plan(
          [
            part({
              id: 1,
              plan_id: 1,
              start_lat: undefined,
              start_lon: undefined,
              start_label: 'Somewhere',
            }),
          ],
          { id: 1, title: 'No coords' },
        ),
      ]);
      renderTimeline();
      const card = screen.getByTestId('part-card-1');
      await userEvent.click(within(card).getByRole('button', { name: /directions/i }));
      await screen.findByRole('menuitem', { name: /waze/i });
      expect(screen.queryByRole('menuitem', { name: /uber|lyft/i })).not.toBeInTheDocument();
    });

    it('hides the Directions button when the plan has no location to route to', () => {
      state.currentTrip = tripWith([
        plan(
          [
            part({
              id: 2,
              plan_id: 2,
              start_lat: undefined,
              start_lon: undefined,
              start_label: '',
              start_address: '',
              end_label: '',
            }),
          ],
          { id: 2, title: 'No location' },
        ),
      ]);
      renderTimeline();
      expect(screen.queryByRole('button', { name: /directions/i })).not.toBeInTheDocument();
    });
  });
});

describe('TripTimeline external plans', () => {
  it('offers no external toggle when the trip has no feed events', async () => {
    vi.spyOn(api, 'getTripExternalEvents').mockResolvedValue([]);
    state.currentTrip = tripWith([
      plan([part({ id: 1, plan_id: 1 })], { id: 1, title: 'Flight out' }),
    ]);
    renderTimeline();
    expect(await screen.findByText('Flight out')).toBeInTheDocument();
    expect(screen.queryByLabelText(/show external plans/i)).not.toBeInTheDocument();
  });

  it('renders feed events as read-only tiles (with feed chip, place and all-day) when on', async () => {
    ext.initial = true;
    vi.spyOn(api, 'getTripExternalEvents').mockResolvedValue([
      externalEvent({
        id: 100,
        title: 'Keynote',
        location: 'Hall A',
        description: 'Opening talk',
        starts_at: '2026-10-12T08:00:00Z',
        ends_at: '2026-10-12T09:00:00Z',
        start_tz: 'UTC',
      }),
      externalEvent({
        id: 101,
        feed_id: 2,
        feed_name: 'Social',
        title: 'Dinner',
        all_day: true,
        starts_at: '2026-10-12T00:00:00Z',
      }),
    ]);
    state.currentTrip = tripWith([
      plan([part({ id: 1, plan_id: 1 })], { id: 1, title: 'Flight out' }),
    ]);
    renderTimeline();
    const tile = await screen.findByTestId('external-event-100');
    expect(within(tile).getByText('Keynote')).toBeInTheDocument();
    expect(within(tile).getByText('PGConf')).toBeInTheDocument(); // per-feed chip
    expect(within(tile).getByText('Hall A')).toBeInTheDocument();
    expect(within(tile).getByText('Opening talk')).toBeInTheDocument();
    const allDay = await screen.findByTestId('external-event-101');
    expect(within(allDay).getByText(/all day/i)).toBeInTheDocument();
  });

  it('reads an external event with no zone in the viewer zone, with its end the same', async () => {
    ext.initial = true;
    setViewerZone('Asia/Tokyo');
    try {
      vi.spyOn(api, 'getTripExternalEvents').mockResolvedValue([
        externalEvent({
          id: 103,
          starts_at: '2026-10-12T08:00:00Z',
          ends_at: '2026-10-12T09:00:00Z',
          start_tz: '',
          start_tz_source: 'unknown',
        }),
      ]);
      state.currentTrip = tripWith([]);
      renderTimeline();
      const tile = await screen.findByTestId('external-event-103');
      expect(tile).toHaveTextContent('17:00 UTC+9 – 18:00 UTC+9');
    } finally {
      setViewerZone(null);
    }
  });

  it('toggling "Show external plans" reveals and hides the feed tiles', async () => {
    ext.initial = false;
    vi.spyOn(api, 'getTripExternalEvents').mockResolvedValue([
      externalEvent({ id: 100, title: 'Keynote' }),
    ]);
    state.currentTrip = tripWith([
      plan([part({ id: 1, plan_id: 1 })], { id: 1, title: 'Flight out' }),
    ]);
    renderTimeline();
    const toggle = await screen.findByLabelText(/show external plans/i);
    expect(screen.queryByTestId('external-event-100')).not.toBeInTheDocument();
    await userEvent.click(toggle);
    expect(await screen.findByTestId('external-event-100')).toBeInTheDocument();
  });

  it('renders an external event even on a day with no bookings', async () => {
    ext.initial = true;
    vi.spyOn(api, 'getTripExternalEvents').mockResolvedValue([
      externalEvent({ id: 102, title: 'Workshop', starts_at: '2026-12-01T10:00:00Z' }),
    ]);
    // No plans at all → the only timeline content is the external event's day.
    state.currentTrip = tripWith([]);
    renderTimeline();
    expect(await screen.findByTestId('external-event-102')).toBeInTheDocument();
  });

  it('keeps the timeline intact when external events fail to load', async () => {
    vi.spyOn(api, 'getTripExternalEvents').mockRejectedValue(new Error('feed down'));
    state.currentTrip = tripWith([
      plan([part({ id: 1, plan_id: 1 })], { id: 1, title: 'Flight out' }),
    ]);
    renderTimeline();
    expect(await screen.findByText('Flight out')).toBeInTheDocument();
    expect(screen.queryByLabelText(/show external plans/i)).not.toBeInTheDocument();
  });
});
