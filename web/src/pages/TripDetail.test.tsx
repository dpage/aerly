import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';

import type { Trip } from '../api/types';
import { setMatchMedia } from '../test/setup';
import { setTripDescriptionCollapsed } from '../lib/tripDescriptionCollapsed';

const h = vi.hoisted(() => ({
  loadTrip: vi.fn(),
  clearCurrentTrip: vi.fn(),
  plansOutsideTripDates: vi.fn(() => false),
  countPlansNeedingZone: vi.fn(() => 0),
  exportTripIcs: vi.fn(() => Promise.resolve()),
  exportTripPdf: vi.fn(() => Promise.resolve()),
  state: {
    currentTrip: null as Trip | null,
    currentTripStatus: 'loading' as 'loading' | 'loaded' | 'error',
    online: true,
  },
}));

vi.mock('../api/client', () => ({
  api: {
    exportTripIcs: (id: number) => h.exportTripIcs(id),
    exportTripPdf: (id: number) => h.exportTripPdf(id),
  },
}));

vi.mock('../state/store', () => ({
  useStore: (sel: (s: Record<string, unknown>) => unknown) =>
    sel({
      currentTrip: h.state.currentTrip,
      currentTripStatus: h.state.currentTripStatus,
      loadTrip: h.loadTrip,
      clearCurrentTrip: h.clearCurrentTrip,
    }),
}));

vi.mock('../pwa', () => ({ useOnlineStatus: () => h.state.online }));

vi.mock('../lib/trip-format', () => ({
  plansOutsideTripDates: (...args: unknown[]) => h.plansOutsideTripDates(...args),
  countPlansNeedingZone: (...args: unknown[]) => h.countPlansNeedingZone(...args),
  fmtTripDates: (t: { starts_on?: string; ends_on?: string }) =>
    `${t.starts_on ?? ''} – ${t.ends_on ?? ''}`,
}));

// Stub child dialogs: reflect their open prop so we can assert toggles, and
// expose close / delete / merge affordances so the parent's onClose,
// onDeleted and onMerged callbacks can be exercised.
function stubDialog(testid: string) {
  return ({
    open,
    onClose,
    onDeleted,
    onMerged,
  }: {
    open: boolean;
    onClose?: () => void;
    onDeleted?: () => void;
    onMerged?: (toTripId: number) => void;
  }) =>
    open ? (
      <div data-testid={testid}>
        <button type="button" onClick={() => onClose?.()}>
          close-{testid}
        </button>
        {onDeleted && (
          <button type="button" onClick={() => onDeleted()}>
            delete-{testid}
          </button>
        )}
        {onMerged && (
          <button type="button" onClick={() => onMerged(8)}>
            merge-{testid}
          </button>
        )}
      </div>
    ) : null;
}
vi.mock('../components/TripEditDialog', () => ({ default: stubDialog('edit-dialog') }));
vi.mock('../components/TripMembersDialog', () => ({ default: stubDialog('members-dialog') }));
vi.mock('../components/CalendarSubscribeDialog', () => ({
  default: stubDialog('subscribe-dialog'),
}));
vi.mock('../components/AddToTripDialog', () => ({ default: stubDialog('add-plan-dialog') }));
vi.mock('../components/TripRemindersDialog', () => ({ default: stubDialog('reminders-dialog') }));

import TripDetail from './TripDetail';

function trip(over: Partial<Trip> = {}): Trip {
  return {
    id: 7,
    name: 'Lisbon',
    destination: 'Portugal',
    description: '',
    my_role: 'owner',
    members: [],
    tags: [],
    plans: [],
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...over,
  } as Trip;
}

// Stand-in for the list routes a tag click lands on. Echoes the current query
// string so a test can assert the ?filter= param the tag navigation set.
function ListStub({ testid }: { testid: string }) {
  const { search } = useLocation();
  return <div data-testid={testid}>{search}</div>;
}

function renderDetail(path: string | { pathname: string; state?: unknown } = '/trips/7') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/trips/:id" element={<TripDetail />}>
          <Route index element={<div data-testid="outlet">timeline body</div>} />
          <Route path="map" element={<div data-testid="outlet">map body</div>} />
          <Route path="explore" element={<div data-testid="outlet">explore body</div>} />
        </Route>
        <Route path="/" element={<ListStub testid="trips-list" />} />
        <Route path="/friends" element={<ListStub testid="friends-list" />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  h.state.currentTrip = null;
  h.state.currentTripStatus = 'loading';
  h.state.online = true;
  h.plansOutsideTripDates.mockReturnValue(false);
  h.countPlansNeedingZone.mockReturnValue(0);
  // Reset the shared (localStorage-backed) description-collapse preference so
  // it doesn't bleed between tests.
  localStorage.clear();
  setTripDescriptionCollapsed(false);
});

describe('TripDetail', () => {
  it('loads the trip on mount and clears it on unmount', async () => {
    const { unmount } = renderDetail();
    await waitFor(() => expect(h.loadTrip).toHaveBeenCalledWith(7));
    unmount();
    expect(h.clearCurrentTrip).toHaveBeenCalled();
  });

  it('shows a spinner (no internal id) before the trip loads', () => {
    renderDetail();
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
    expect(screen.queryByText('Trip #7')).not.toBeInTheDocument();
    expect(screen.queryByTestId('outlet')).not.toBeInTheDocument();
  });

  it('does not load when the id is not a finite number', () => {
    renderDetail('/trips/not-a-number');
    expect(h.loadTrip).not.toHaveBeenCalled();
    expect(screen.queryByText(/Trip #/)).not.toBeInTheDocument();
  });

  it('shows a clean message (no internal id) when an open trip cannot be loaded', () => {
    h.state.currentTripStatus = 'error';
    renderDetail('/trips/7');
    expect(screen.getByText(/couldn't be loaded/i)).toBeInTheDocument();
    expect(screen.queryByText('Trip #7')).not.toBeInTheDocument();
    expect(screen.queryByTestId('outlet')).not.toBeInTheDocument();
  });

  it('explains an uncached trip is unavailable offline', () => {
    h.state.currentTripStatus = 'error';
    h.state.online = false;
    renderDetail('/trips/7');
    expect(screen.getByText(/isn't saved for offline viewing/i)).toBeInTheDocument();
  });

  it('renders the loaded trip name and the Edit/Share/Subscribe/Export actions for an owner', () => {
    h.state.currentTrip = trip();
    renderDetail();
    expect(screen.getByRole('heading', { name: 'Lisbon' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /edit/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /share/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /subscribe/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /export \.ics/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /download pdf/i })).toBeInTheDocument();
  });

  it('renders the trip description as Markdown when present, expanded by default', () => {
    h.state.currentTrip = trip({ description: 'See the [blog](https://ex.com) for photos.' });
    renderDetail();
    const link = screen.getByRole('link', { name: 'blog' });
    expect(link).toHaveAttribute('href', 'https://ex.com');
    expect(screen.getByRole('button', { name: /description/i })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it('renders no description block (or its toggle) when the description is blank', () => {
    h.state.currentTrip = trip({ description: '   ' });
    renderDetail();
    expect(screen.queryByRole('link', { name: 'blog' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /description/i })).not.toBeInTheDocument();
  });

  it('collapsing the description persists the preference to localStorage', async () => {
    h.state.currentTrip = trip({ description: 'Some notes' });
    renderDetail();
    const toggle = screen.getByRole('button', { name: /description/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(localStorage.getItem('aerly:trip_description_collapsed')).toBe('1');
  });

  it('starts collapsed when the stored preference says so', () => {
    setTripDescriptionCollapsed(true);
    h.state.currentTrip = trip({ description: 'Some notes' });
    renderDetail();
    expect(screen.getByRole('button', { name: /description/i })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('downloads the trip .ics when Export is clicked', async () => {
    h.state.currentTrip = trip();
    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: /export \.ics/i }));
    expect(h.exportTripIcs).toHaveBeenCalledWith(7);
  });

  it('downloads the trip PDF when Download PDF is clicked', async () => {
    h.state.currentTrip = trip();
    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: /download pdf/i }));
    expect(h.exportTripPdf).toHaveBeenCalledWith(7);
  });

  it('surfaces an error when the .ics export fails', async () => {
    h.exportTripIcs.mockRejectedValueOnce(new Error('Not found.'));
    h.state.currentTrip = trip();
    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: /export \.ics/i }));
    expect(await screen.findByText(/couldn't download this trip: not found/i)).toBeInTheDocument();
  });

  it('surfaces an error when the PDF export fails', async () => {
    h.exportTripPdf.mockRejectedValueOnce(new Error('Boom.'));
    h.state.currentTrip = trip();
    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: /download pdf/i }));
    expect(await screen.findByText(/couldn't download this trip: boom/i)).toBeInTheDocument();
  });

  it('dismisses the export error alert via its close button', async () => {
    h.exportTripIcs.mockRejectedValueOnce(new Error('Nope.'));
    h.state.currentTrip = trip();
    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: /export \.ics/i }));
    expect(await screen.findByText(/couldn't download this trip: nope/i)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /close/i }));
    await waitFor(() =>
      expect(screen.queryByText(/couldn't download this trip: nope/i)).not.toBeInTheDocument(),
    );
  });

  it('hides the server-mutating actions when offline', () => {
    h.state.currentTrip = trip();
    h.state.online = false;
    renderDetail();
    expect(screen.getByRole('heading', { name: 'Lisbon' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /new plan/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /edit/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /share/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /subscribe/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /reminders/i })).not.toBeInTheDocument();
  });

  it('shows destination and from/to dates on the meta line', () => {
    h.state.currentTrip = trip({
      destination: 'Portugal',
      starts_on: '2026-10-01',
      ends_on: '2026-10-05',
    });
    renderDetail();
    expect(screen.getByRole('heading', { name: 'Lisbon' })).toBeInTheDocument();
    // Destination + date span render as a single secondary line; the "·"
    // separator only appears when both parts are present.
    expect(screen.getByText(/Portugal ·/)).toBeInTheDocument();
  });

  it('shows only the destination on the meta line when the trip has no dates', () => {
    h.state.currentTrip = trip({ destination: 'Portugal' });
    renderDetail();
    // No date span → no separator, just the destination.
    expect(screen.getByText('Portugal')).toBeInTheDocument();
  });

  it('puts the meta line and the actions on the row below the trip name', () => {
    h.state.currentTrip = trip({ destination: 'Portugal' });
    renderDetail();
    const meta = screen.getByText('Portugal');
    const share = screen.getByRole('button', { name: /share/i });
    // Wide layout is two rows: name on its own, meta + actions together below,
    // so a long name can never squeeze the button labels into wrapping (#115).
    expect(meta.parentElement).toBe(share.parentElement);
    expect(screen.getByRole('heading', { name: 'Lisbon' }).parentElement).not.toBe(
      share.parentElement,
    );
  });

  it('right-aligns the header actions for a viewer on a trip with no meta', () => {
    // No destination and no dates → no meta line to push the buttons over, and
    // a viewer has no New plan button either, so the row itself must align them.
    h.state.currentTrip = trip({ destination: '', my_role: 'viewer' });
    renderDetail();
    const row = screen.getByRole('button', { name: /share/i }).parentElement as HTMLElement;
    expect(screen.queryByText('Portugal')).not.toBeInTheDocument();
    expect(getComputedStyle(row).justifyContent).toBe('flex-end');
  });

  it('keeps the reminder switch off the page and opens it from the Reminders action', async () => {
    h.state.currentTrip = trip();
    renderDetail();
    expect(screen.queryByRole('checkbox', { name: /reminders/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId('reminders-dialog')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^reminders: /i }));
    expect(screen.getByTestId('reminders-dialog')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /close-reminders-dialog/i }));
    expect(screen.queryByTestId('reminders-dialog')).not.toBeInTheDocument();
  });

  it('shows the Reminders icon as active when this member has opted in', () => {
    h.state.currentTrip = trip({ reminder_opted_in: true });
    renderDetail();
    const btn = screen.getByRole('button', { name: 'Reminders: on' });
    expect(btn.querySelector('[data-testid="NotificationsActiveOutlinedIcon"]')).not.toBeNull();
  });

  it('shows the Reminders icon as inactive when this member has not opted in', () => {
    h.state.currentTrip = trip({ reminder_opted_in: false });
    renderDetail();
    const btn = screen.getByRole('button', { name: 'Reminders: off' });
    expect(btn.querySelector('[data-testid="NotificationsNoneOutlinedIcon"]')).not.toBeNull();
  });

  it('offers Reminders to viewers, since the opt-in is their own', () => {
    h.state.currentTrip = trip({ my_role: 'viewer' });
    renderDetail();
    expect(screen.getByRole('button', { name: /^reminders: /i })).toBeInTheDocument();
  });

  it('hides Edit for viewers', () => {
    h.state.currentTrip = trip({ my_role: 'viewer' });
    renderDetail();
    expect(screen.queryByRole('button', { name: /edit/i })).not.toBeInTheDocument();
    // Share is still available to everyone with the trip loaded.
    expect(screen.getByRole('button', { name: /share/i })).toBeInTheDocument();
  });

  it('shows New plan for an owner and opens the add-plan dialog', async () => {
    h.state.currentTrip = trip();
    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: /new plan/i }));
    expect(screen.getByTestId('add-plan-dialog')).toBeInTheDocument();
  });

  it('hides New plan for viewers', () => {
    h.state.currentTrip = trip({ my_role: 'viewer' });
    renderDetail();
    expect(screen.queryByRole('button', { name: /new plan/i })).not.toBeInTheDocument();
  });

  it('closes the add-plan dialog via its onClose', async () => {
    h.state.currentTrip = trip();
    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: /new plan/i }));
    await userEvent.click(screen.getByRole('button', { name: 'close-add-plan-dialog' }));
    expect(screen.queryByTestId('add-plan-dialog')).not.toBeInTheDocument();
  });

  it('opens the edit dialog', async () => {
    h.state.currentTrip = trip();
    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: /edit/i }));
    expect(screen.getByTestId('edit-dialog')).toBeInTheDocument();
  });

  it('opens the members (share) dialog', async () => {
    h.state.currentTrip = trip();
    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: /share/i }));
    expect(screen.getByTestId('members-dialog')).toBeInTheDocument();
  });

  it('opens the subscribe dialog', async () => {
    h.state.currentTrip = trip();
    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: /subscribe/i }));
    expect(screen.getByTestId('subscribe-dialog')).toBeInTheDocument();
  });

  it('closes the edit dialog via its onClose', async () => {
    h.state.currentTrip = trip();
    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: /^edit$/i }));
    expect(screen.getByTestId('edit-dialog')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'close-edit-dialog' }));
    expect(screen.queryByTestId('edit-dialog')).not.toBeInTheDocument();
  });

  it('navigates home when the edit dialog reports a deletion', async () => {
    h.state.currentTrip = trip();
    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: /^edit$/i }));
    await userEvent.click(screen.getByRole('button', { name: 'delete-edit-dialog' }));
    expect(screen.getByTestId('trips-list')).toBeInTheDocument();
  });

  it('opens the destination trip when the edit dialog reports a merge', async () => {
    h.state.currentTrip = trip();
    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: /^edit$/i }));
    await userEvent.click(screen.getByRole('button', { name: 'merge-edit-dialog' }));
    await waitFor(() => expect(h.loadTrip).toHaveBeenCalledWith(8));
  });

  it('closes the members dialog via its onClose', async () => {
    h.state.currentTrip = trip();
    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: /share/i }));
    await userEvent.click(screen.getByRole('button', { name: 'close-members-dialog' }));
    expect(screen.queryByTestId('members-dialog')).not.toBeInTheDocument();
  });

  it('closes the subscribe dialog via its onClose', async () => {
    h.state.currentTrip = trip();
    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: /subscribe/i }));
    await userEvent.click(screen.getByRole('button', { name: 'close-subscribe-dialog' }));
    expect(screen.queryByTestId('subscribe-dialog')).not.toBeInTheDocument();
  });

  it('navigates back to the trips list', async () => {
    h.state.currentTrip = trip();
    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: /trips/i }));
    expect(screen.getByTestId('trips-list')).toBeInTheDocument();
  });

  it("returns to the friends' trips list when opened from there", async () => {
    h.state.currentTrip = trip();
    renderDetail({ pathname: '/trips/7', state: { from: '/friends' } });
    await userEvent.click(screen.getByRole('button', { name: /trips/i }));
    expect(screen.getByTestId('friends-list')).toBeInTheDocument();
  });

  it("returns to the friends' list even after switching tabs", async () => {
    h.state.currentTrip = trip();
    renderDetail({ pathname: '/trips/7', state: { from: '/friends' } });
    // Switching tabs replaces location.state; the captured origin must survive.
    await userEvent.click(screen.getByRole('tab', { name: 'Map' }));
    await userEvent.click(screen.getByRole('button', { name: /trips/i }));
    expect(screen.getByTestId('friends-list')).toBeInTheDocument();
  });

  it('renders clickable tag chips for a loaded trip', () => {
    h.state.currentTrip = trip({ tags: ['Nordic', 'ARN'] });
    renderDetail();
    expect(screen.getByRole('button', { name: 'Nordic' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'ARN' })).toBeInTheDocument();
  });

  it('renders no tag chips when the trip has no tags', () => {
    h.state.currentTrip = trip({ tags: [] });
    renderDetail();
    expect(screen.queryByRole('button', { name: 'Nordic' })).not.toBeInTheDocument();
  });

  it('clicking a tag returns to the origin list with that tag pre-set as the filter', async () => {
    h.state.currentTrip = trip({ tags: ['Nordic'] });
    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: 'Nordic' }));
    // Deep-linked/refreshed detail has no origin, so it falls back to home ('/')
    // and lands there with the filter already applied.
    expect(screen.getByTestId('trips-list')).toHaveTextContent('filter=Nordic');
  });

  it("routes the tag filter to the friends' list when opened from there", async () => {
    h.state.currentTrip = trip({ tags: ['Nordic'] });
    renderDetail({ pathname: '/trips/7', state: { from: '/friends' } });
    await userEvent.click(screen.getByRole('button', { name: 'Nordic' }));
    expect(screen.getByTestId('friends-list')).toHaveTextContent('filter=Nordic');
  });

  it('URL-encodes tags that contain special characters', async () => {
    h.state.currentTrip = trip({ tags: ['New York'] });
    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: 'New York' }));
    expect(screen.getByTestId('trips-list')).toHaveTextContent('filter=New%20York');
  });

  it('renders the timeline outlet by default and switches to map', async () => {
    h.state.currentTrip = trip();
    renderDetail();
    expect(screen.getByTestId('outlet')).toHaveTextContent('timeline body');
    await userEvent.click(screen.getByRole('tab', { name: 'Map' }));
    await waitFor(() => expect(screen.getByTestId('outlet')).toHaveTextContent('map body'));
  });

  it('switches back to timeline from the map tab', async () => {
    h.state.currentTrip = trip();
    renderDetail('/trips/7/map');
    expect(screen.getByTestId('outlet')).toHaveTextContent('map body');
    await userEvent.click(screen.getByRole('tab', { name: 'Timeline' }));
    await waitFor(() => expect(screen.getByTestId('outlet')).toHaveTextContent('timeline body'));
  });

  it('switches to the explore tab and back to timeline', async () => {
    h.state.currentTrip = trip();
    renderDetail();
    expect(screen.getByTestId('outlet')).toHaveTextContent('timeline body');
    await userEvent.click(screen.getByRole('tab', { name: 'Explore' }));
    await waitFor(() => expect(screen.getByTestId('outlet')).toHaveTextContent('explore body'));
    await userEvent.click(screen.getByRole('tab', { name: 'Timeline' }));
    await waitFor(() => expect(screen.getByTestId('outlet')).toHaveTextContent('timeline body'));
  });

  it('shows the explore tab body on a direct /explore navigation', () => {
    h.state.currentTrip = trip();
    renderDetail('/trips/7/explore');
    expect(screen.getByTestId('outlet')).toHaveTextContent('explore body');
  });

  it('warns about out-of-range plans with an Edit hint for editors', () => {
    h.state.currentTrip = trip();
    h.plansOutsideTripDates.mockReturnValue(true);
    renderDetail();
    expect(screen.getByText(/check the dates with Edit/i)).toBeInTheDocument();
  });

  it('warns about out-of-range plans without the Edit hint for viewers', () => {
    h.state.currentTrip = trip({ my_role: 'viewer' });
    h.plansOutsideTripDates.mockReturnValue(true);
    renderDetail();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/Some plans fall outside this trip's dates\.$/);
    expect(screen.queryByText(/check the dates with Edit/i)).not.toBeInTheDocument();
  });

  it('does not warn when no plans are out of range', () => {
    h.state.currentTrip = trip();
    h.plansOutsideTripDates.mockReturnValue(false);
    renderDetail();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says how many plans need a time zone', () => {
    h.state.currentTrip = trip();
    h.countPlansNeedingZone.mockReturnValue(3);
    renderDetail();
    expect(screen.getByText('3 plans need a time zone')).toBeInTheDocument();
  });

  it('uses the singular for one plan', () => {
    h.state.currentTrip = trip();
    h.countPlansNeedingZone.mockReturnValue(1);
    renderDetail();
    expect(screen.getByText('1 plan needs a time zone')).toBeInTheDocument();
  });

  it('treats a different loaded trip id as not-yet-loaded', () => {
    h.state.currentTrip = trip({ id: 99 });
    renderDetail('/trips/7');
    // currentTrip.id (99) !== route id (7) → still loading: spinner, no id, no Share.
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
    expect(screen.queryByText('Trip #7')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /share/i })).not.toBeInTheDocument();
  });
});

describe('TripDetail (narrow / mobile)', () => {
  beforeEach(() => setMatchMedia(true));

  it('keeps the trip name and dates visible (not squeezed out by the actions)', () => {
    h.state.currentTrip = trip({
      destination: 'Portugal',
      starts_on: '2026-10-01',
      ends_on: '2026-10-05',
    });
    renderDetail();
    expect(screen.getByRole('heading', { name: 'Lisbon' })).toBeInTheDocument();
    expect(screen.getByText(/Portugal ·/)).toBeInTheDocument();
  });

  it('keeps New plan as a primary action and folds Edit/Share/Subscribe into a menu', async () => {
    h.state.currentTrip = trip();
    renderDetail();
    // New plan stays a first-class button.
    expect(screen.getByRole('button', { name: /new plan/i })).toBeInTheDocument();
    // The secondary actions are not loose buttons any more.
    expect(screen.queryByRole('button', { name: /^edit$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^share$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^subscribe$/i })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /more actions/i }));
    expect(screen.getByRole('menuitem', { name: /edit/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /share/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /subscribe/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /export \.ics/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /download pdf/i })).toBeInTheDocument();
  });

  it('exports the trip .ics from the overflow menu', async () => {
    h.state.currentTrip = trip();
    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: /more actions/i }));
    await userEvent.click(screen.getByRole('menuitem', { name: /export \.ics/i }));
    expect(h.exportTripIcs).toHaveBeenCalledWith(7);
  });

  it('downloads the trip PDF from the overflow menu', async () => {
    h.state.currentTrip = trip();
    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: /more actions/i }));
    await userEvent.click(screen.getByRole('menuitem', { name: /download pdf/i }));
    expect(h.exportTripPdf).toHaveBeenCalledWith(7);
  });

  it('opens the edit dialog from the overflow menu', async () => {
    h.state.currentTrip = trip();
    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: /more actions/i }));
    await userEvent.click(screen.getByRole('menuitem', { name: /edit/i }));
    expect(screen.getByTestId('edit-dialog')).toBeInTheDocument();
  });

  it('opens the share dialog from the overflow menu', async () => {
    h.state.currentTrip = trip();
    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: /more actions/i }));
    await userEvent.click(screen.getByRole('menuitem', { name: /share/i }));
    expect(screen.getByTestId('members-dialog')).toBeInTheDocument();
  });

  it('opens the reminders dialog from the overflow menu', async () => {
    h.state.currentTrip = trip();
    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: /more actions/i }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Reminders: off' }));
    expect(screen.getByTestId('reminders-dialog')).toBeInTheDocument();
  });

  it('opens the subscribe dialog from the overflow menu', async () => {
    h.state.currentTrip = trip();
    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: /more actions/i }));
    await userEvent.click(screen.getByRole('menuitem', { name: /subscribe/i }));
    expect(screen.getByTestId('subscribe-dialog')).toBeInTheDocument();
  });

  it('omits Edit from the overflow menu for viewers but keeps Share/Subscribe', async () => {
    h.state.currentTrip = trip({ my_role: 'viewer' });
    renderDetail();
    expect(screen.queryByRole('button', { name: /new plan/i })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /more actions/i }));
    expect(screen.queryByRole('menuitem', { name: /edit/i })).not.toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /share/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /subscribe/i })).toBeInTheDocument();
  });

  it('navigates back to the trips list via the back button', async () => {
    h.state.currentTrip = trip();
    renderDetail();
    await userEvent.click(screen.getByRole('button', { name: /back to trips/i }));
    expect(screen.getByTestId('trips-list')).toBeInTheDocument();
  });
});
