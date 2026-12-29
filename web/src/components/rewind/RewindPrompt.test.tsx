import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import type { Trip } from '../../api/types';
import { setViewerZone } from '../../lib/time';
import RewindPrompt from './RewindPrompt';

const trip = (over: Partial<Trip> = {}) =>
  ({
    id: 1,
    name: 'Synthetic',
    viewer_is_passenger: true,
    span_start: '2026-05-01T10:00:00Z',
    span_end: '2026-05-08T10:00:00Z',
    ...over,
  }) as Trip;

const show = (trips = [trip()]) =>
  render(
    <MemoryRouter>
      <RewindPrompt trips={trips} />
    </MemoryRouter>,
  );
const link = () => screen.queryByRole('link', { name: 'Open Aerly Rewind' });
const on = (date: string) => vi.setSystemTime(new Date(`${date}T12:00:00Z`));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  on('2026-12-29');
  setViewerZone('Europe/London');
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  setViewerZone(null);
});

describe('RewindPrompt', () => {
  it('offers the year in December, and the year just ended in January', () => {
    show();
    expect(link()).toHaveAttribute('href', '/history/rewind/2026');
    on('2027-01-15');
    show();
    expect(screen.getAllByRole('link')[1]).toHaveAttribute('href', '/history/rewind/2026');
  });

  it.each([
    ['outside the season', '2026-11-20', {}],
    [
      'without a trip that year',
      '2026-12-29',
      { span_start: '2025-05-01', span_end: '2025-05-02' },
    ],
    ['with only a trip still to start', '2026-12-29', { span_start: '2026-12-30T10:00:00Z' }],
    ['when not travelling on the trip', '2026-12-29', { viewer_is_passenger: false }],
    ['with no dates', '2026-12-29', { span_start: undefined, span_end: undefined }],
  ])('says nothing %s', (_, date, over) => {
    on(date);
    show([trip(over)]);
    expect(link()).toBeNull();
  });

  it('counts a trip with a start but no end', () => {
    show([trip({ span_end: undefined })]);
    expect(link()).not.toBeNull();
  });

  it('stays dismissed for that year, and comes back the next', () => {
    const { unmount } = show();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(link()).toBeNull();
    unmount();
    show();
    expect(link()).toBeNull();
    on('2027-12-29');
    show([trip({ span_start: '2027-05-01T10:00:00Z', span_end: '2027-05-02T10:00:00Z' })]);
    expect(link()).toHaveAttribute('href', '/history/rewind/2027');
  });

  it('can be dismissed for the visit when storage is blocked', () => {
    const blocked = () => {
      throw new Error('blocked');
    };
    vi.spyOn(localStorage, 'getItem').mockImplementation(blocked);
    vi.spyOn(localStorage, 'setItem').mockImplementation(blocked);
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(link()).toBeNull();
  });
});
