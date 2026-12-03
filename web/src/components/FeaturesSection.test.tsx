import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { User } from '../api/types';

const h = vi.hoisted(() => ({
  setHiddenFeatures: vi.fn(),
  setError: vi.fn(),
  state: {
    me: null as User | null,
    capabilities: { explore_enabled: true } as { explore_enabled?: boolean },
  },
}));

vi.mock('../state/store', () => ({
  useStore: (sel: (s: Record<string, unknown>) => unknown) =>
    sel({
      me: h.state.me,
      capabilities: h.state.capabilities,
      setHiddenFeatures: h.setHiddenFeatures,
      setError: h.setError,
    }),
}));

import FeaturesSection from './FeaturesSection';

function user(over: Partial<User> = {}): User {
  return {
    id: 1,
    username: 'octocat',
    name: 'Octo Cat',
    avatar_url: '',
    is_superuser: false,
    is_active: true,
    has_logged_in: true,
    home_address: '',
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.state.me = user();
  h.state.capabilities = { explore_enabled: true };
  h.setHiddenFeatures.mockResolvedValue(undefined);
});

describe('FeaturesSection', () => {
  it('defaults both boxes to unchecked (everything shown)', () => {
    render(<FeaturesSection />);
    expect(screen.getByRole('checkbox', { name: /hide explore/i })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: /hide maps/i })).not.toBeChecked();
  });

  it('reflects stored hide preferences', () => {
    h.state.me = user({ hide_explore: true, hide_maps: true });
    render(<FeaturesSection />);
    expect(screen.getByRole('checkbox', { name: /hide explore/i })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /hide maps/i })).toBeChecked();
  });

  it('drops the "Hide Explore" toggle when Explore is unavailable server-side', () => {
    h.state.capabilities = { explore_enabled: false };
    render(<FeaturesSection />);
    // Nothing to hide when Explore isn't available at all.
    expect(screen.queryByRole('checkbox', { name: /hide explore/i })).not.toBeInTheDocument();
    // The maps toggle is unaffected.
    expect(screen.getByRole('checkbox', { name: /hide maps/i })).toBeInTheDocument();
  });

  it('saves hide_explore when the Explore box is ticked', async () => {
    render(<FeaturesSection />);
    await userEvent.click(screen.getByRole('checkbox', { name: /hide explore/i }));
    expect(h.setHiddenFeatures).toHaveBeenCalledWith({ hide_explore: true });
  });

  it('saves hide_maps when the maps box is ticked', async () => {
    render(<FeaturesSection />);
    await userEvent.click(screen.getByRole('checkbox', { name: /hide maps/i }));
    expect(h.setHiddenFeatures).toHaveBeenCalledWith({ hide_maps: true });
  });

  it('surfaces a save failure via setError', async () => {
    h.setHiddenFeatures.mockRejectedValueOnce(new Error('boom'));
    render(<FeaturesSection />);
    await userEvent.click(screen.getByRole('checkbox', { name: /hide explore/i }));
    await waitFor(() => expect(h.setError).toHaveBeenCalledWith('boom'));
  });

  it('leaves ride services off by default and ticks the stored ones', () => {
    render(<FeaturesSection />);
    expect(screen.getByRole('checkbox', { name: /show uber/i })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: /show lyft/i })).not.toBeChecked();
  });

  it('adds and removes a ride service, keeping the others', async () => {
    h.state.me = user({ ride_services: ['lyft'] });
    const { unmount } = render(<FeaturesSection />);
    expect(screen.getByRole('checkbox', { name: /show lyft/i })).toBeChecked();
    await userEvent.click(screen.getByRole('checkbox', { name: /show uber/i }));
    expect(h.setHiddenFeatures).toHaveBeenCalledWith({ ride_services: ['lyft', 'uber'] });
    unmount();

    h.state.me = user({ ride_services: ['lyft', 'uber'] });
    render(<FeaturesSection />);
    await userEvent.click(screen.getByRole('checkbox', { name: /show lyft/i }));
    expect(h.setHiddenFeatures).toHaveBeenLastCalledWith({ ride_services: ['uber'] });
  });

  it('shows every maps app by default and hides or restores one, keeping the rest', async () => {
    const { unmount } = render(<FeaturesSection />);
    expect(screen.getByRole('checkbox', { name: /show apple maps/i })).toBeChecked();
    await userEvent.click(screen.getByRole('checkbox', { name: /show waze/i }));
    expect(h.setHiddenFeatures).toHaveBeenCalledWith({ hidden_map_services: ['waze'] });
    unmount();

    h.state.me = user({ hidden_map_services: ['apple', 'waze'] });
    render(<FeaturesSection />);
    expect(screen.getByRole('checkbox', { name: /show google maps/i })).toBeChecked();
    await userEvent.click(screen.getByRole('checkbox', { name: /show apple maps/i }));
    expect(h.setHiddenFeatures).toHaveBeenLastCalledWith({ hidden_map_services: ['waze'] });
  });

  it('holds the ride checkboxes disabled until a save settles', async () => {
    let settle!: () => void;
    h.setHiddenFeatures.mockReturnValueOnce(new Promise<void>((r) => (settle = r)));
    render(<FeaturesSection />);
    await userEvent.click(screen.getByRole('checkbox', { name: /show uber/i }));
    expect(screen.getByRole('checkbox', { name: /show lyft/i })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: /show waze/i })).toBeDisabled();
    settle();
    await waitFor(() => expect(screen.getByRole('checkbox', { name: /show lyft/i })).toBeEnabled());
  });
});
