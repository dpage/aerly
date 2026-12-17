import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

import type { Plan, PlanType, Trip } from '../api/types';

const store = vi.hoisted(() => ({ tripRevisions: {} as Record<number, number> }));
vi.mock('../state/store', () => ({
  useStore: (sel: (s: { users: unknown[]; tripRevisions: Record<number, number> }) => unknown) =>
    sel({ users: [], tripRevisions: store.tripRevisions }),
}));
vi.mock('../api/client', () => ({ api: { getTrip: vi.fn() } }));

import TripCalendar from './TripCalendar';
import { api } from '../api/client';

const mockGetTrip = api.getTrip as unknown as ReturnType<typeof vi.fn>;

const now = new Date();
const MONTH = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
const day = (n: number) => `${MONTH}-${String(n).padStart(2, '0')}`;

function trip(over: Partial<Trip> = {}): Trip {
  return { id: 1, name: 'Trip', members: [], ...over } as Trip;
}

function block(at: string) {
  return { at, tz: 'UTC', tz_source: 'confirmed', place: '', kind: 'scheduled', delay_min: 0 };
}

function plan(id: number, type: PlanType, title: string, start: string, end?: string): Plan {
  const part = {
    id,
    plan_id: id,
    type,
    starts_at: start,
    ends_at: end,
    effective_at: start,
    start: block(start),
    end: end ? block(end) : undefined,
  };
  return { id, title, parts: [part] } as unknown as Plan;
}

function Where() {
  return <div>at {useLocation().pathname}</div>;
}

function calendar(trips: Trip[], byOwner = false) {
  return (
    <MemoryRouter>
      <Routes>
        <Route path="/" element={<TripCalendar trips={trips} byOwner={byOwner} />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>
  );
}

function renderCalendar(trips: Trip[], byOwner = false) {
  return render(calendar(trips, byOwner));
}

/** A getTrip result the test settles by hand. */
function deferred() {
  let resolve!: (v: unknown) => void;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

const monthHeading = () => screen.getByRole('heading', { level: 6 }).textContent;

beforeEach(() => {
  vi.clearAllMocks();
  mockGetTrip.mockResolvedValue({});
  store.tripRevisions = {};
});

describe('TripCalendar', () => {
  it('shows check in and check out entries, and opens the trip from one', async () => {
    mockGetTrip.mockResolvedValue({
      plans: [
        plan(1, 'hotel', 'Grand', `${day(10)}T15:00:00Z`, `${day(12)}T11:00:00Z`),
        plan(2, 'flight', '', `${day(10)}T08:00:00Z`),
      ],
    });
    renderCalendar([trip({ id: 7, starts_on: day(10), ends_on: day(12) })]);

    expect(await screen.findByRole('button', { name: /Check out: Grand/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Flight/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Check in: Grand/ }));
    expect(screen.getByText('at /trips/7')).toBeInTheDocument();
  });

  it.each(['Enter', ' '])('opens a trip from its bar and an entry with "%s"', async (key) => {
    mockGetTrip.mockResolvedValue({
      plans: [plan(1, 'meeting', 'Standup', `${day(10)}T09:00:00Z`)],
    });
    const trips = [trip({ id: 7, name: 'Lisbon', starts_on: day(10) })];

    const bar = renderCalendar(trips);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Lisbon' }), { key });
    expect(screen.getByText('at /trips/7')).toBeInTheDocument();
    bar.unmount();

    renderCalendar(trips);
    fireEvent.keyDown(await screen.findByRole('button', { name: /Standup/ }), { key });
    expect(screen.getByText('at /trips/7')).toBeInTheDocument();
  });

  it('places overlapping and partly dated trips, and counts undated ones', () => {
    renderCalendar(
      [
        trip({ id: 1, name: 'Long', starts_on: day(8), ends_on: day(20) }),
        trip({ id: 2, name: 'Inferred', effective_start: day(10), effective_end: day(11) }),
        trip({ id: 3, name: 'EndOnly', ends_on: day(10) }),
        trip({ id: 4, name: 'Reversed', starts_on: day(12), ends_on: day(10) }),
        trip({ id: 5, name: 'Undated' }),
      ],
      true,
    );
    for (const name of ['Long', 'Inferred', 'EndOnly', 'Reversed']) {
      expect(screen.getAllByRole('button', { name }).length).toBeGreaterThan(0);
    }
    expect(screen.getByText(/1 trip has no dates yet/)).toBeInTheDocument();
  });

  it("shows a plan that falls outside its trip's dates", async () => {
    mockGetTrip.mockResolvedValue({
      plans: [plan(1, 'meeting', 'Late meeting', `${day(15)}T09:00:00Z`)],
    });
    renderCalendar([
      trip({
        id: 7,
        name: 'Long ago',
        starts_on: '2000-01-01',
        ends_on: '2000-01-02',
        effective_start: '2000-01-01',
        effective_end: day(15),
      }),
    ]);
    expect(await screen.findByRole('button', { name: /Late meeting/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Long ago' })).not.toBeInTheDocument();
  });

  it('pluralises the undated and failed notes', async () => {
    mockGetTrip.mockRejectedValue(new Error('nope'));
    renderCalendar([
      trip({ id: 1, starts_on: day(10) }),
      trip({ id: 2, starts_on: day(10) }),
      trip({ id: 3 }),
      trip({ id: 4 }),
    ]);
    expect(screen.getByText(/2 trips have no dates yet/)).toBeInTheDocument();
    expect(await screen.findByText(/Couldn't load plans for 2 trips/)).toBeInTheDocument();
  });

  it('moves between months and remembers the one shown', async () => {
    const first = renderCalendar([]);
    const current = monthHeading();

    await userEvent.click(screen.getByRole('button', { name: 'Next month' }));
    const next = monthHeading();
    expect(next).not.toBe(current);
    first.unmount();
    renderCalendar([]);
    expect(monthHeading()).toBe(next);

    await userEvent.click(screen.getByRole('button', { name: 'Previous month' }));
    expect(monthHeading()).toBe(current);
    await userEvent.click(screen.getByRole('button', { name: 'Previous month' }));
    await userEvent.click(screen.getByRole('button', { name: 'Today' }));
    expect(monthHeading()).toBe(current);
  });

  it('fetches only the changed trip again after a live update', async () => {
    mockGetTrip.mockImplementation((id: number) =>
      Promise.resolve({ plans: [plan(id, 'meeting', `Old ${id}`, `${day(10)}T09:00:00Z`)] }),
    );
    const trips = [trip({ id: 1, starts_on: day(10) }), trip({ id: 2, starts_on: day(10) })];
    const view = renderCalendar(trips);
    expect(await screen.findByRole('button', { name: /Old 2/ })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /Old 1/ })).toBeInTheDocument();
    expect(mockGetTrip).toHaveBeenCalledTimes(2);

    mockGetTrip.mockResolvedValue({
      plans: [plan(1, 'meeting', 'New 1', `${day(10)}T09:00:00Z`)],
    });
    store.tripRevisions = { 1: 1 };
    view.rerender(calendar(trips));

    expect(await screen.findByRole('button', { name: /New 1/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Old 1/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Old 2/ })).toBeInTheDocument();
    expect(mockGetTrip).toHaveBeenCalledTimes(3);
    expect(mockGetTrip).toHaveBeenLastCalledWith(1);
  });

  it('does not request a trip again whilst its fetch is in flight', async () => {
    const pending = deferred();
    mockGetTrip.mockReturnValue(pending.promise);
    const view = renderCalendar([trip({ id: 1, starts_on: day(10) })]);
    // A store update hands the calendar a new trips array mid-fetch.
    view.rerender(calendar([trip({ id: 1, starts_on: day(10) })]));
    expect(mockGetTrip).toHaveBeenCalledTimes(1);

    await act(async () => {
      pending.resolve({ plans: [plan(1, 'meeting', 'Standup', `${day(10)}T09:00:00Z`)] });
    });
    expect(screen.getByRole('button', { name: /Standup/ })).toBeInTheDocument();
    expect(mockGetTrip).toHaveBeenCalledTimes(1);
  });

  it('keeps the plans on screen when a live refetch fails', async () => {
    mockGetTrip.mockResolvedValueOnce({
      plans: [plan(1, 'meeting', 'Standup', `${day(10)}T09:00:00Z`)],
    });
    const trips = [trip({ id: 1, starts_on: day(10) })];
    const view = renderCalendar(trips);
    expect(await screen.findByRole('button', { name: /Standup/ })).toBeInTheDocument();

    const failing = deferred();
    mockGetTrip.mockReturnValueOnce(failing.promise.then(() => Promise.reject(new Error('down'))));
    store.tripRevisions = { 1: 1 };
    view.rerender(calendar(trips));
    await act(async () => {
      failing.resolve(undefined);
    });
    expect(mockGetTrip).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: /Standup/ })).toBeInTheDocument();
    expect(screen.queryByText(/Couldn't load plans/)).not.toBeInTheDocument();
  });

  it('keeps the newer plans when an older fetch finishes last', async () => {
    const older = deferred();
    const newer = deferred();
    mockGetTrip.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const trips = [trip({ id: 1, starts_on: day(10) })];
    const view = renderCalendar(trips);
    store.tripRevisions = { 1: 1 };
    view.rerender(calendar(trips));
    expect(mockGetTrip).toHaveBeenCalledTimes(2);

    await act(async () => {
      newer.resolve({ plans: [plan(1, 'meeting', 'Newer', `${day(10)}T09:00:00Z`)] });
    });
    await act(async () => {
      older.resolve({ plans: [plan(1, 'meeting', 'Older', `${day(10)}T09:00:00Z`)] });
    });
    expect(screen.getByRole('button', { name: /Newer/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Older/ })).not.toBeInTheDocument();
    expect(mockGetTrip).toHaveBeenCalledTimes(2);
  });
});
