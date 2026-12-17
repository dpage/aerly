import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { Trip } from '../api/types';

const h = vi.hoisted(() => ({
  mergeTrip: vi.fn(),
  listTrips: vi.fn(),
  setError: vi.fn(),
  setNotice: vi.fn(),
  state: { trips: [] as Trip[] },
}));

vi.mock('../state/store', () => ({
  useStore: (sel: (s: Record<string, unknown>) => unknown) =>
    sel({
      trips: h.state.trips,
      mergeTrip: h.mergeTrip,
      listTrips: h.listTrips,
      setError: h.setError,
      setNotice: h.setNotice,
    }),
}));

import MergeTripDialog from './MergeTripDialog';

function trip(over: Partial<Trip> = {}): Trip {
  return {
    id: 7,
    name: 'Lisbon',
    destination: '',
    my_role: 'owner',
    members: [],
    tags: [],
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...over,
  };
}

function render_(
  t: Trip = trip(),
  onClose: () => void = () => {},
  onMerged: (id: number) => void = () => {},
) {
  return render(<MergeTripDialog open trip={t} onClose={onClose} onMerged={onMerged} />);
}

async function pickPorto() {
  await userEvent.click(screen.getByRole('combobox', { name: /merge into/i }));
  await userEvent.click(await screen.findByRole('option', { name: 'Porto' }));
}

beforeEach(() => {
  vi.clearAllMocks();
  h.state.trips = [
    trip({ id: 7, name: 'Lisbon', my_role: 'owner' }), // this trip
    trip({ id: 8, name: 'Porto', my_role: 'editor' }), // editable elsewhere
    trip({ id: 9, name: 'Madrid', my_role: 'viewer' }), // not editable
  ];
});

describe('MergeTripDialog', () => {
  it('renders nothing and does not refresh trips when closed', () => {
    render(<MergeTripDialog open={false} trip={trip()} onClose={() => {}} onMerged={() => {}} />);
    expect(screen.queryByRole('heading', { name: /merge plans/i })).not.toBeInTheDocument();
    expect(h.listTrips).not.toHaveBeenCalled();
  });

  it('lists only other trips the viewer can edit, after refreshing them', async () => {
    render_();
    expect(h.listTrips).toHaveBeenCalled();
    await userEvent.click(screen.getByRole('combobox', { name: /merge into/i }));
    expect(await screen.findByRole('option', { name: 'Porto' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Lisbon' })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Madrid' })).not.toBeInTheDocument();
  });

  it('merges, keeping the source by default, then notifies and reports the destination', async () => {
    h.mergeTrip.mockResolvedValue({ moved: 3, source_deleted: false });
    const onClose = vi.fn();
    const onMerged = vi.fn();
    render_(trip(), onClose, onMerged);
    expect(screen.getByRole('button', { name: /^merge$/i })).toBeDisabled();
    await pickPorto();
    await userEvent.click(screen.getByRole('button', { name: /^merge$/i }));
    await waitFor(() => expect(h.mergeTrip).toHaveBeenCalledWith(7, 8, false));
    expect(h.setNotice).toHaveBeenCalledWith({
      message: 'Moved 3 plans to Porto',
      severity: 'success',
    });
    expect(onClose).toHaveBeenCalled();
    expect(onMerged).toHaveBeenCalledWith(8);
  });

  it('lets the owner delete the emptied trip, and says "plan" for one', async () => {
    h.mergeTrip.mockResolvedValue({ moved: 1, source_deleted: true });
    render_();
    await pickPorto();
    await userEvent.click(screen.getByRole('checkbox', { name: /delete "lisbon" afterwards/i }));
    await userEvent.click(screen.getByRole('button', { name: /^merge$/i }));
    await waitFor(() => expect(h.mergeTrip).toHaveBeenCalledWith(7, 8, true));
    expect(h.setNotice).toHaveBeenCalledWith({
      message: 'Moved 1 plan to Porto',
      severity: 'success',
    });
  });

  it('offers no delete option to an editor', () => {
    render_(trip({ my_role: 'editor' }));
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('surfaces merge errors via setError and stays open', async () => {
    h.mergeTrip.mockRejectedValue(new Error('merge boom'));
    const onClose = vi.fn();
    render_(trip(), onClose);
    await pickPorto();
    await userEvent.click(screen.getByRole('button', { name: /^merge$/i }));
    await waitFor(() => expect(h.setError).toHaveBeenCalledWith('merge boom'));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows a helpful message and no Merge button when there is nowhere to merge into', () => {
    h.state.trips = [trip()];
    render_();
    expect(screen.getByText(/don.t have another trip/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^merge$/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /close/i })).toBeInTheDocument();
  });

  it('is read-only offline: an info notice, no Merge, and no trip refresh', () => {
    const original = navigator.onLine;
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    try {
      render_();
      expect(screen.getByText(/offline/i)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^merge$/i })).not.toBeInTheDocument();
      expect(h.listTrips).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: original });
    }
  });
});
