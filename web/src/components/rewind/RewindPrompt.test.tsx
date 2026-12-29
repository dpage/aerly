import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const h = vi.hoisted(() => ({ travelHistory: vi.fn() }));
vi.mock('../../api/client', () => ({ api: { travelHistory: h.travelHistory } }));

import type { Trip } from '../../api/types';
import { setViewerZone } from '../../lib/time';
import { rewindSample } from '../../test/rewind-fixtures';
import { PARIS, travelPart, travelResponse } from '../../test/travel-fixtures';
import RewindPrompt from './RewindPrompt';

const TRIPS = [{ id: 1, name: 'Synthetic' } as Trip];

// Render, then let the request and the code it loads settle.
async function show(trips = TRIPS) {
  const view = render(
    <MemoryRouter>
      <RewindPrompt trips={trips} />
    </MemoryRouter>,
  );
  await act(async () => {
    await Promise.allSettled(h.travelHistory.mock.results.map((r) => r.value as unknown));
    await vi.dynamicImportSettled();
  });
  return view;
}
const link = () => screen.queryByRole('link', { name: 'Open Aerly Rewind' });
const close = () => fireEvent.click(screen.getByRole('button', { name: 'Close' }));
const on = (date: string) => vi.setSystemTime(new Date(`${date}T12:00:00Z`));

beforeEach(() => {
  h.travelHistory.mockReset().mockResolvedValue(rewindSample());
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
  it.each(['2026-12-29', '2027-01-15'])('offers 2026 on %s', async (date) => {
    on(date);
    await show();
    expect(link()).toHaveAttribute('href', '/history/rewind/2026');
  });

  it('asks for nothing outside the season or without trips', async () => {
    await show([]);
    on('2026-11-20');
    await show();
    expect(link()).toBeNull();
    expect(h.travelHistory).not.toHaveBeenCalled();
  });

  it('says nothing when the year has no travel so far', async () => {
    h.travelHistory.mockResolvedValue(
      travelResponse([
        travelPart({ trip: 1, start: '2025-05-01T08:00', end: '2025-05-01T10:00', to: PARIS }),
        travelPart({ trip: 2, start: '2026-12-30T08:00', end: '2026-12-30T10:00', to: PARIS }),
      ]),
    );
    await show();
    expect(h.travelHistory).toHaveBeenCalledOnce();
    expect(link()).toBeNull();
  });

  it('says nothing when the request fails, or finishes after leaving', async () => {
    h.travelHistory.mockRejectedValue(new Error('offline'));
    (await show()).unmount();
    h.travelHistory.mockResolvedValue(rewindSample());
    render(
      <MemoryRouter>
        <RewindPrompt trips={TRIPS} />
      </MemoryRouter>,
    ).unmount();
    await act(() => vi.dynamicImportSettled());
    expect(link()).toBeNull();
  });

  it('stays dismissed for that year, and comes back the next', async () => {
    const { unmount } = await show();
    close();
    expect(link()).toBeNull();
    unmount();
    (await show()).unmount();
    expect(h.travelHistory).toHaveBeenCalledOnce();
    on('2027-12-29');
    h.travelHistory.mockResolvedValue(
      travelResponse([travelPart({ start: '2027-05-01T08:00', end: '2027-05-01T10:00' })]),
    );
    await show();
    expect(link()).toHaveAttribute('href', '/history/rewind/2027');
  });

  it('can be dismissed for the visit when storage is blocked', async () => {
    const blocked = () => {
      throw new Error('blocked');
    };
    vi.spyOn(localStorage, 'getItem').mockImplementation(blocked);
    vi.spyOn(localStorage, 'setItem').mockImplementation(blocked);
    await show();
    close();
    expect(link()).toBeNull();
  });
});
