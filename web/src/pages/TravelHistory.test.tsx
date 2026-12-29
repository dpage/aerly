import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

import type { FlightDetail, PlanPart, TravelHistoryResponse } from '../api/types';
import maplibreMock, { FakeMap, resetMaplibreMock } from '../test/maplibre-mock';
import { NEW_YORK, PARIS, ROME, travelPart, travelResponse } from '../test/travel-fixtures';
import { setViewerZone } from '../lib/time';

const h = vi.hoisted(() => ({
  travelHistory: vi.fn(),
  state: { me: { hide_maps: false } as { hide_maps?: boolean } | null },
}));

vi.mock('maplibre-gl', () => ({ default: maplibreMock, ...maplibreMock }));
vi.mock('../api/client', () => ({ api: { travelHistory: h.travelHistory } }));
vi.mock('../state/store', () => ({
  useStore: (sel: (s: typeof h.state) => unknown) => sel(h.state),
}));

import TravelHistory from './TravelHistory';

function flight(ident: string, origin: string, dest: string): FlightDetail {
  return {
    ident,
    origin_iata: origin,
    dest_iata: dest,
    flight_status: 'Arrived',
    scheduled_out: '',
    scheduled_in: '',
  } as FlightDetail;
}

// Synthetic trips either side of "today" (17 December 2026): Paris last year,
// New York this year and Rome next year, plus a cancelled flight.
function sample(): TravelHistoryResponse {
  const hotel = (name: string) =>
    ({ hotel: { property_name: name, kind: 'Hotel' } }) as Partial<PlanPart>;
  return travelResponse(
    [
      travelPart({
        trip: 1,
        start: '2025-03-10T08:00',
        end: '2025-03-10T10:20',
        to: PARIS,
        over: { flight: flight('BA304', 'LHR', 'CDG') },
      }),
      travelPart({
        trip: 1,
        type: 'hotel',
        start: '2025-03-10T15:00',
        end: '2025-03-13T11:00',
        from: PARIS,
        over: hotel('Hôtel Synthétique'),
      }),
      travelPart({
        trip: 2,
        start: '2026-05-01T10:00',
        end: '2026-05-01T13:00',
        to: NEW_YORK,
        over: { flight: flight('BA117', 'LHR', 'JFK') },
      }),
      travelPart({
        trip: 2,
        type: 'hotel',
        start: '2026-05-01T15:00',
        end: '2026-05-03T11:00',
        from: NEW_YORK,
        over: hotel('Midtown Test Hotel'),
      }),
      travelPart({
        trip: 2,
        start: '2026-05-04T09:00',
        end: '2026-05-04T21:00',
        from: NEW_YORK,
        to: PARIS,
        over: { flight: flight('XX1', 'JFK', 'CDG'), status: 'cancelled' },
      }),
      travelPart({ trip: 3, start: '2027-02-01T09:00', end: '2027-02-01T12:30', to: ROME }),
      travelPart({
        trip: 3,
        type: 'hotel',
        start: '2027-02-01T15:00',
        end: '2027-02-04T11:00',
        from: ROME,
        over: hotel('Roma Test Inn'),
      }),
    ],
    [
      { id: 1, name: 'Synthetic Paris' },
      { id: 2, name: 'Synthetic New York' },
      { id: 3, name: 'Synthetic Rome' },
    ],
  );
}

function renderPage(path = '/history') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <TravelHistory />
    </MemoryRouter>,
  );
}

async function loaded() {
  return screen.findByRole('heading', { name: 'Days per country' });
}

beforeEach(() => {
  resetMaplibreMock();
  h.travelHistory.mockReset();
  h.state.me = { hide_maps: false };
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-17T12:00:00Z') });
  setViewerZone('Europe/London');
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ type: 'FeatureCollection', features: [] }),
      }),
    ),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setViewerZone(null);
});

describe('TravelHistory', () => {
  it('shows a spinner whilst loading and the error when the request fails', async () => {
    let fail: (e: Error) => void = () => undefined;
    h.travelHistory.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    renderPage();
    expect(screen.getByLabelText('Loading travel history')).toBeInTheDocument();
    fail(new Error('Server unavailable'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Server unavailable');
  });

  it('explains an empty history', async () => {
    h.travelHistory.mockResolvedValue(travelResponse([]));
    renderPage();
    expect(await screen.findByText(/Nothing to show yet/)).toBeInTheDocument();
  });

  it('shows every section for the past by default', async () => {
    h.travelHistory.mockResolvedValue(sample());
    renderPage();
    await loaded();
    expect(within(screen.getByTestId('tile-trips')).getByText('2')).toBeInTheDocument();
    // All time has nothing to compare with.
    expect(screen.queryByText(/^Same as|^\+|^−/)).not.toBeInTheDocument();
    for (const title of ['Year by year', 'Places', 'Getting around', 'Where you stayed', 'Map']) {
      expect(screen.getByRole('heading', { name: title })).toBeInTheDocument();
    }
    expect(screen.getByRole('button', { name: '2025: 3 nights' })).toBeInTheDocument();
    expect(screen.getByText('1 cancelled plan in this period not counted.')).toBeInTheDocument();
    expect(screen.getByTestId('travel-map')).toBeInTheDocument();
    expect(FakeMap.instances).toHaveLength(1);
    expect(screen.getByTestId('schengen-check')).toHaveTextContent('Schengen area');
  });

  it('leaves the map out when maps are hidden', async () => {
    h.state.me = { hide_maps: true };
    h.travelHistory.mockResolvedValue(sample());
    renderPage();
    await loaded();
    expect(screen.queryByRole('heading', { name: 'Map' })).not.toBeInTheDocument();
    expect(FakeMap.instances).toHaveLength(0);
  });

  it('shows a year when its bar is clicked, compared with the year before', async () => {
    h.travelHistory.mockResolvedValue(sample());
    renderPage();
    await loaded();
    await userEvent.click(screen.getByRole('button', { name: '2026: 2 nights' }));
    expect(screen.getByRole('button', { name: '2026: 2 nights' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByLabelText('From')).toHaveValue('2026-01-01');
    expect(screen.getByLabelText('To')).toHaveValue('2026-12-31');
    expect(within(screen.getByTestId('tile-trips')).getByText('1')).toBeInTheDocument();
    expect(within(screen.getByTestId('tile-trips')).getByText('Same as 2025')).toBeInTheDocument();
  });

  it('switches to upcoming trips and narrows by search', async () => {
    h.travelHistory.mockResolvedValue(sample());
    renderPage();
    await loaded();
    await userEvent.click(screen.getByRole('button', { name: 'Upcoming' }));
    expect(screen.getByRole('button', { name: '2027: 3 nights' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^2025/ })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Search places'), { target: { value: 'atlantis' } });
    expect(screen.getByText('No trips match these filters.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Places' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Year by year' })).not.toBeInTheDocument();
  });

  it('opens a place to list the trips that went there', async () => {
    h.travelHistory.mockResolvedValue(sample());
    renderPage();
    await loaded();
    const places = screen.getByRole('heading', { name: 'Places' }).closest('section')!;
    await userEvent.click(within(places).getByText('France'));
    const link = await screen.findByRole('link', { name: 'Synthetic Paris' });
    expect(link).toHaveAttribute('href', '/trips/1');
  });

  it('downloads the days per country as CSV', async () => {
    h.travelHistory.mockResolvedValue(sample());
    // jsdom has no object URLs; lend it a pair for this test only.
    const createObjectURL = vi.fn(() => 'blob:travel');
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);
    try {
      renderPage();
      await loaded();
      await userEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
      expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
      expect(click).toHaveBeenCalled();
      expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe(
        'aerly-days-per-country-2025-03-10-2026-12-17.csv',
      );
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:travel');
    } finally {
      click.mockRestore();
      Reflect.deleteProperty(URL, 'createObjectURL');
      Reflect.deleteProperty(URL, 'revokeObjectURL');
    }
  });

  it('ignores a response that arrives after the page has gone', async () => {
    let resolve: (r: TravelHistoryResponse) => void = () => undefined;
    h.travelHistory.mockReturnValue(new Promise((r) => (resolve = r)));
    const { unmount } = renderPage();
    unmount();
    resolve(sample());
    await waitFor(() => expect(h.travelHistory).toHaveBeenCalledTimes(1));
  });

  it.each([
    ['2026', 'This year'],
    ['2025', 'Last year'],
    ['2024', 'Custom dates'],
    ['nonsense', 'All time'],
  ])('opens on the period ?year=%s asks for', async (year, period) => {
    h.travelHistory.mockResolvedValue(sample());
    renderPage(`/history?year=${year}`);
    await loaded();
    expect(screen.getByRole('combobox', { name: 'Period' })).toHaveTextContent(period);
  });

  it('offers a Rewind for each year travelled in so far', async () => {
    h.travelHistory.mockResolvedValue(sample());
    renderPage();
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Aerly Rewind' }));
    const items = screen.getAllByRole('menuitem');
    expect(items.map((i) => i.getAttribute('href'))).toEqual([
      '/history/rewind/2026',
      '/history/rewind/2025',
    ]);
    fireEvent.keyDown(items[0], { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });
});
