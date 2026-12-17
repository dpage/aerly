import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('./TripReminderToggle', () => ({
  default: ({ trip }: { trip: { id: number } }) => <div data-testid="toggle">trip {trip.id}</div>,
}));

vi.mock('./TripNoCheckedBagsToggle', () => ({
  default: ({ trip }: { trip: { id: number } }) => <div data-testid="bags">bags {trip.id}</div>,
}));

import TripRemindersDialog from './TripRemindersDialog';
import type { Trip } from '../api/types';

const trip = { id: 7, name: 'Test Trip' } as Trip;

describe('TripRemindersDialog', () => {
  it('shows no dialog when closed but keeps the toggle mounted, so a pending save stays guarded', () => {
    render(<TripRemindersDialog open={false} trip={trip} onClose={() => {}} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByTestId('toggle')).toBeInTheDocument();
    expect(screen.getByTestId('bags')).toBeInTheDocument();
  });

  it('shows the trip reminder toggle and explains the delivery channels', () => {
    render(<TripRemindersDialog open trip={trip} onClose={() => {}} />);
    expect(screen.getByRole('dialog', { name: 'Reminders' })).toBeInTheDocument();
    expect(screen.getByTestId('toggle')).toHaveTextContent('trip 7');
    expect(screen.getByText(/in-app and by email/i)).toBeInTheDocument();
    expect(screen.getByTestId('bags')).toHaveTextContent('bags 7');
    expect(screen.getByText(/baggage belt/i)).toBeInTheDocument();
  });

  it('closes via Done', async () => {
    const onClose = vi.fn();
    render(<TripRemindersDialog open trip={trip} onClose={onClose} />);
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onClose).toHaveBeenCalled();
  });
});
