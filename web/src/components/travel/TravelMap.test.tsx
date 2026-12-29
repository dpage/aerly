import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';

import maplibreMock, { FakeMap, FakePopup, resetMaplibreMock } from '../../test/maplibre-mock';

vi.mock('maplibre-gl', () => ({ default: maplibreMock, ...maplibreMock }));

import TravelMap from './TravelMap';
import { COUNTRIES_URL } from '../../lib/travel/world-map';

const OUTLINES = { type: 'FeatureCollection', features: [] };
const PINS = {
  countries: ['fr', 'it'],
  pins: [
    { key: 'fr|paris', name: 'Paris', lat: 48.86, lon: 2.35, trips: 2 },
    { key: 'it|rome', name: 'Rome', lat: 41.9, lon: 12.5, trips: 1 },
  ],
};

beforeEach(() => resetMaplibreMock());
afterEach(() => vi.unstubAllGlobals());

function stubFetch(res: unknown) {
  const fetch = vi.fn(() => (res instanceof Error ? Promise.reject(res) : Promise.resolve(res)));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

describe('TravelMap', () => {
  it('shades the countries visited, pins the cities and fits them in view', async () => {
    const fetch = stubFetch({ ok: true, json: () => Promise.resolve(OUTLINES) });
    render(<TravelMap data={PINS} />);
    const map = FakeMap.instances[0];
    expect(map.setFilter).toHaveBeenCalledWith('travel-countries', [
      'in',
      ['get', 'iso'],
      ['literal', ['fr', 'it']],
    ]);
    const pins = map.getSource('travel-pins')!.setData.mock
      .calls[0][0] as GeoJSON.FeatureCollection;
    expect(pins.features).toHaveLength(2);
    expect(map.fitBounds).toHaveBeenCalledWith(
      [
        [2.35, 41.9],
        [12.5, 48.86],
      ],
      expect.anything(),
    );
    expect(fetch).toHaveBeenCalledWith(COUNTRIES_URL);
    await waitFor(() =>
      expect(map.getSource('travel-countries')!.setData).toHaveBeenCalledWith(OUTLINES),
    );
  });

  it('opens a popup for a clicked pin and ignores a click on nothing', () => {
    stubFetch({ ok: true, json: () => Promise.resolve(OUTLINES) });
    render(<TravelMap data={PINS} />);
    const map = FakeMap.instances[0];
    map.fireLayer('click', 'travel-pins', { features: [] });
    expect(FakePopup.instances).toHaveLength(0);
    map.fireLayer('click', 'travel-pins', {
      features: [{ properties: { name: 'Paris', trips: 2 } }],
      lngLat: [2.35, 48.86],
    });
    expect(FakePopup.instances[0].html).toBe('Paris: 2 trips');
    expect(FakePopup.instances[0].added).toBe(true);
  });

  it('updates when the data changes, and skips fitting with no pins', () => {
    stubFetch({ ok: true, json: () => Promise.resolve(OUTLINES) });
    const { rerender } = render(<TravelMap data={PINS} />);
    const map = FakeMap.instances[0];
    map.fitBounds.mockClear();
    rerender(<TravelMap data={{ countries: [], pins: [] }} />);
    expect(map.setFilter).toHaveBeenLastCalledWith('travel-countries', [
      'in',
      ['get', 'iso'],
      ['literal', []],
    ]);
    expect(map.fitBounds).not.toHaveBeenCalled();
  });

  it('leaves the countries unshaded when the outlines cannot be fetched', async () => {
    const fetch = stubFetch({ ok: false, status: 404 });
    render(<TravelMap data={PINS} />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(FakeMap.instances[0].getSource('travel-countries')!.setData).not.toHaveBeenCalled();
  });

  it('drops outlines that arrive after the map has gone', async () => {
    const resolvers: ((v: unknown) => void)[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise((r) => resolvers.push(r))),
    );
    const gone = render(<TravelMap data={PINS} />);
    render(<TravelMap data={PINS} />);
    const [goneMap, liveMap] = FakeMap.instances;
    gone.unmount();
    expect(goneMap.remove).toHaveBeenCalled();
    // Both fetches settle the same way, the gone map's first, so once the live
    // map has its outlines the gone map's fetch has finished too.
    for (const r of resolvers) r({ ok: true, json: () => Promise.resolve(OUTLINES) });
    await waitFor(() =>
      expect(liveMap.getSource('travel-countries')!.setData).toHaveBeenCalledWith(OUTLINES),
    );
    expect(goneMap.getSource('travel-countries')!.setData).not.toHaveBeenCalled();
  });
});
