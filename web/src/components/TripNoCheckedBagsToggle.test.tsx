import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const h = vi.hoisted(() => ({
  setTripNoCheckedBags: vi.fn(),
  setError: vi.fn(),
}));

vi.mock('../state/store', () => ({
  useStore: (sel: (s: Record<string, unknown>) => unknown) =>
    sel({ setTripNoCheckedBags: h.setTripNoCheckedBags, setError: h.setError }),
}));

import TripNoCheckedBagsToggle from './TripNoCheckedBagsToggle';
import type { Trip } from '../api/types';

const trip = (noBags: boolean) => ({ id: 7, no_checked_bags: noBags }) as Trip;

beforeEach(() => {
  vi.clearAllMocks();
  h.setTripNoCheckedBags.mockResolvedValue(undefined);
});

describe('TripNoCheckedBagsToggle', () => {
  it('reflects the trip and turns the flag on', async () => {
    render(<TripNoCheckedBagsToggle trip={trip(false)} />);
    const sw = screen.getByRole('checkbox', { name: /no checked bags/i });
    expect(sw).not.toBeChecked();
    await userEvent.click(sw);
    await waitFor(() => expect(h.setTripNoCheckedBags).toHaveBeenCalledWith(7, true));
    expect(sw).toBeChecked();
  });

  it('turns the flag off', async () => {
    render(<TripNoCheckedBagsToggle trip={trip(true)} />);
    await userEvent.click(screen.getByRole('checkbox', { name: /no checked bags/i }));
    await waitFor(() => expect(h.setTripNoCheckedBags).toHaveBeenCalledWith(7, false));
  });

  it('reverts and reports an error when the save fails', async () => {
    h.setTripNoCheckedBags.mockRejectedValue(new Error('boom'));
    render(<TripNoCheckedBagsToggle trip={trip(false)} />);
    const sw = screen.getByRole('checkbox', { name: /no checked bags/i });
    await userEvent.click(sw);
    await waitFor(() => expect(h.setError).toHaveBeenCalledWith('boom'));
    expect(sw).not.toBeChecked();
  });
});
