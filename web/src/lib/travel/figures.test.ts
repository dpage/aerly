import { describe, expect, it } from 'vitest';

import type { FlightDetail, PlanPart } from '../../api/types';
import {
  DUBAI,
  LONDON,
  LYON,
  NEW_YORK,
  PARIS,
  ROME,
  travelPart,
  travelResponse,
} from '../../test/travel-fixtures';
import {
  buildReport,
  gettingAround,
  headline,
  mapData,
  partMiles,
  places,
  propertyName,
  searchTrips,
  stays,
  yearByYear,
} from './figures';
import { greatCircleMiles } from '../great-circle';
import { prepare } from './prepare';

const TODAY = '2026-12-17';
const ALL = { from: null, to: null };

function fd(ident: string, origin: string, dest: string, over: Partial<FlightDetail> = {}) {
  return {
    ident,
    origin_iata: origin,
    dest_iata: dest,
    flight_status: 'Arrived',
    scheduled_out: '',
    scheduled_in: '',
    ...over,
  } as FlightDetail;
}

// Three synthetic trips: France in March 2025 (a night with nothing booked),
// New York in May 2026 (an overnight flight home) and Rome next year.
function sample(extra: PlanPart[] = []) {
  return prepare(
    travelResponse(
      [
        travelPart({
          trip: 1,
          start: '2025-03-10T08:00',
          end: '2025-03-10T10:20',
          to: PARIS,
          over: {
            flight: fd('BA304', 'LHR', 'CDG', {
              scheduled_out: '2025-03-10T08:00:00Z',
              scheduled_in: '2025-03-10T09:20:00Z',
              actual_out: '2025-03-10T08:10:00Z',
              actual_in: '2025-03-10T09:25:00Z',
            }),
          },
        }),
        travelPart({
          trip: 1,
          type: 'hotel',
          start: '2025-03-10T15:00',
          end: '2025-03-13T11:00',
          from: PARIS,
          over: {
            hotel: { property_name: 'Hôtel Synthétique', kind: 'Hotel' } as PlanPart['hotel'],
          },
        }),
        travelPart({
          trip: 1,
          type: 'train',
          start: '2025-03-13T09:00',
          end: '2025-03-13T11:00',
          from: PARIS,
          to: LYON,
        }),
        travelPart({
          trip: 1,
          start: '2025-03-14T18:00',
          end: '2025-03-14T18:40',
          from: LYON,
          to: LONDON,
          over: {
            flight: fd('AF1234', 'LYS', 'LHR', {
              scheduled_out: '2025-03-14T17:00:00Z',
              scheduled_in: '2025-03-14T18:40:00Z',
            }),
          },
        }),
        travelPart({
          trip: 2,
          start: '2026-05-01T10:00',
          end: '2026-05-01T13:00',
          to: NEW_YORK,
          over: { flight: fd('BA117', 'LHR', 'JFK') },
        }),
        travelPart({
          trip: 2,
          type: 'hotel',
          start: '2026-05-01T15:00',
          end: '2026-05-03T11:00',
          from: NEW_YORK,
          over: { hotel: { property_name: '', kind: '' } as PlanPart['hotel'], title: 'Midtown' },
        }),
        travelPart({
          trip: 2,
          start: '2026-05-03T18:00',
          end: '2026-05-04T06:00',
          from: NEW_YORK,
          to: LONDON,
          over: { flight: fd('BA112', 'JFK', 'LHR') },
        }),
        travelPart({ trip: 3, start: '2027-02-01T09:00', end: '2027-02-01T12:30', to: ROME }),
        travelPart({
          trip: 3,
          type: 'hotel',
          start: '2027-02-01T15:00',
          end: '2027-02-04T11:00',
          from: ROME,
        }),
        ...extra,
      ],
      [
        { id: 1, name: 'Synthetic France' },
        { id: 2, name: 'Synthetic New York' },
        { id: 3, name: 'Synthetic Rome' },
      ],
    ),
  );
}

const PAST = { from: null, to: TODAY };

describe('headline', () => {
  it('counts trips, nights, days, countries, cities and distance', () => {
    const p = sample();
    const h = headline(p.trips, PAST);
    expect(h).toMatchObject({
      trips: 2,
      nights: 7,
      noAccommodationNights: 1,
      days: 9,
      countries: 2,
      cities: 3,
    });
    const legs = p.parts.filter((tp) => tp.startDate <= TODAY);
    const miles = legs.reduce((s, tp) => s + partMiles(tp), 0);
    expect(h.miles).toBeCloseTo(miles);
    expect(h.miles).toBeGreaterThan(6000);
  });

  it('counts a night once when trips overlap', () => {
    const p = prepare(
      travelResponse([
        travelPart({
          trip: 1,
          type: 'hotel',
          start: '2025-01-01T15:00',
          end: '2025-01-03T10:00',
          from: ROME,
        }),
        travelPart({
          trip: 2,
          type: 'hotel',
          start: '2025-01-02T15:00',
          end: '2025-01-04T10:00',
          from: ROME,
        }),
      ]),
    );
    expect(headline(p.trips, ALL)).toMatchObject({ trips: 2, nights: 3, days: 4, cities: 1 });
  });

  it('counts only what falls inside the range', () => {
    const p = sample();
    const h = headline(p.trips, { from: '2025-03-12', to: '2025-03-13' });
    expect(h).toMatchObject({ trips: 1, nights: 2, noAccommodationNights: 1, days: 2, cities: 1 });
    // Only the train started inside the range.
    expect(h.miles).toBeCloseTo(greatCircleMiles(PARIS.lat, PARIS.lon, LYON.lat, LYON.lon));
  });

  it('counts no distance for a part missing a coordinate', () => {
    const p = prepare(
      travelResponse([
        travelPart({ start: '2025-01-01T09:00', end: '2025-01-01T10:00', to: null }),
      ]),
    );
    expect(partMiles(p.parts[0])).toBe(0);
  });
});

describe('searchTrips', () => {
  it('matches a city, a country name or an exact country code', () => {
    const p = sample();
    const names = (q: string) => searchTrips(p.trips, q).map((t) => t.name);
    expect(names('france')).toEqual(['Synthetic France']);
    expect(names(' LYON ')).toEqual(['Synthetic France']);
    expect(names('us')).toEqual(['Synthetic New York']);
    expect(names('york')).toEqual(['Synthetic New York']);
    expect(names('nowhere')).toEqual([]);
    expect(names('  ')).toHaveLength(3);
  });

  it('does not match a place the trip only passed through', () => {
    // London is where the trips start and finish, so it is never visited.
    expect(searchTrips(sample().trips, 'london')).toEqual([]);
  });
});

describe('yearByYear', () => {
  it('runs from the first to the last year, with empty years in between', () => {
    const p = sample([
      travelPart({
        trip: 4,
        type: 'hotel',
        start: '2023-06-01T15:00',
        end: '2023-06-02T10:00',
        from: ROME,
      }),
    ]);
    expect(yearByYear(p.trips, 'past', TODAY)).toEqual([
      { year: 2023, nights: 1, trips: 1, countries: 1, miles: 0 },
      { year: 2024, nights: 0, trips: 0, countries: 0, miles: 0 },
      expect.objectContaining({ year: 2025, nights: 4, trips: 1, countries: 1 }),
      expect.objectContaining({ year: 2026, nights: 3, trips: 1, countries: 1 }),
    ]);
    expect(yearByYear(p.trips, 'upcoming', TODAY)).toEqual([
      expect.objectContaining({ year: 2027, nights: 3, trips: 1, countries: 1 }),
    ]);
  });

  it('is empty with nothing in view', () => {
    expect(yearByYear(sample().trips.slice(0, 2), 'upcoming', TODAY)).toEqual([]);
  });
});

describe('places', () => {
  it('lists countries and cities with trips, nights and the last visit', () => {
    const { countries, cities } = places(sample().trips, PAST);
    expect(countries).toEqual([
      {
        key: 'fr',
        name: 'France',
        countryCode: 'fr',
        trips: 1,
        nights: 3,
        lastVisit: '2025-03-13',
        tripIds: [1],
      },
      {
        key: 'us',
        name: 'United States',
        countryCode: 'us',
        trips: 1,
        nights: 2,
        lastVisit: '2026-05-02',
        tripIds: [2],
      },
    ]);
    expect(cities.map((c) => [c.name, c.nights, c.lastVisit])).toEqual([
      ['Paris', 3, '2025-03-12'],
      ['New York', 2, '2026-05-02'],
      ['Lyon', 0, '2025-03-13'],
    ]);
  });

  it('counts a stay that began before the range by its nights inside it', () => {
    const { cities } = places(sample().trips, { from: '2025-03-11', to: '2025-03-12' });
    expect(cities).toEqual([expect.objectContaining({ name: 'Paris', nights: 2, trips: 1 })]);
  });

  it('counts a stay with only a country, and skips one with no place', () => {
    const p = prepare(
      travelResponse([
        travelPart({
          type: 'hotel',
          start: '2025-01-01T15:00',
          end: '2025-01-02T10:00',
          from: { ...ROME, city: '' },
        }),
        travelPart({
          type: 'hotel',
          start: '2025-01-05T15:00',
          end: '2025-01-06T10:00',
          from: null,
        }),
      ]),
    );
    const out = places(p.trips, ALL);
    expect(out.countries).toEqual([expect.objectContaining({ key: 'it', nights: 1 })]);
    expect(out.cities).toEqual([]);
  });
});

describe('gettingAround', () => {
  it('counts each mode and the flight details', () => {
    const g = gettingAround(sample().trips, PAST);
    expect(g.modes.flight.count).toBe(4);
    expect(g.modes.train.count).toBe(1);
    expect(g.modes.ground).toEqual({ count: 0, miles: 0 });
    expect(g.modes.vehicle_hire).toEqual({ count: 0, miles: 0 });
    const f = g.flights;
    // Actual times for BA304 (75 min), the timetable for AF1234 (100 min).
    expect(f.minutes).toBe(175);
    expect(f.airports).toBe(4);
    expect(f.mostVisited).toEqual({ iata: 'LHR', count: 4 });
    expect(f.airlines).toBe(2);
    expect(f.mostAirline).toEqual({ code: 'BA', count: 3 });
    // The two New York legs are the same distance; the later one wins.
    expect(f.longest).toMatchObject({ ident: 'BA112', origin: 'JFK', dest: 'LHR' });
    expect(f.earthLaps).toBeCloseTo(g.modes.flight.miles / 24901);
  });

  it('copes with flights that have no details or no usable times', () => {
    const p = prepare(
      travelResponse([
        travelPart({
          start: '2025-01-01T09:00',
          end: '2025-01-01T10:00',
          to: PARIS,
          over: { title: 'Hop' },
        }),
        travelPart({
          start: '2025-01-02T09:00',
          end: '2025-01-02T10:00',
          from: PARIS,
          to: LONDON,
          over: {
            flight: fd('', '', '', {
              scheduled_out: '2025-01-02T10:00:00Z',
              scheduled_in: '2025-01-02T09:00:00Z',
            }),
          },
        }),
        travelPart({
          start: '2025-01-03T09:00',
          end: '2025-01-03T10:00',
          to: null,
          over: {
            flight: fd('BA1', 'LHR', '', { scheduled_out: 'nonsense', scheduled_in: 'nonsense' }),
          },
        }),
        travelPart({
          type: 'ground',
          start: '2025-01-04T09:00',
          end: '2025-01-04T10:00',
          to: LONDON,
        }),
      ]),
    );
    const g = gettingAround(p.trips, ALL);
    expect(g.modes.flight.count).toBe(3);
    expect(g.modes.ground.count).toBe(1);
    expect(g.flights.minutes).toBe(0);
    expect(g.flights.airports).toBe(1);
    expect(g.flights.mostAirline).toEqual({ code: 'BA', count: 1 });
    // The Paris legs tie on distance, so the later one is the longest; it has
    // no ident or airports, so its title and place labels stand in.
    expect(g.flights.longest).toEqual({
      ident: '',
      origin: 'Paris',
      dest: 'London',
      miles: expect.any(Number),
    });
  });

  it('has no highlights without flights', () => {
    const g = gettingAround([], ALL);
    expect(g.flights).toMatchObject({ longest: null, mostVisited: null, mostAirline: null });
  });

  it('names the longest flight from its title when it has no details', () => {
    const p = prepare(
      travelResponse([
        travelPart({
          start: '2025-01-01T09:00',
          end: '2025-01-01T13:00',
          to: DUBAI,
          over: { title: 'Charter' },
        }),
      ]),
    );
    expect(gettingAround(p.trips, ALL).flights.longest?.ident).toBe('Charter');
  });
});

describe('stays', () => {
  it('totals nights by kind and finds the most-stayed and the longest stay', () => {
    const s = stays(sample().trips, PAST);
    expect(s.byKind).toEqual([
      { kind: 'Hotel', nights: 3 },
      { kind: 'Accommodation', nights: 2 },
    ]);
    expect(s.mostStayed).toEqual({ name: 'Hôtel Synthétique', nights: 3 });
    expect(s.longest).toEqual({
      name: 'Hôtel Synthétique',
      nights: 3,
      tripId: 1,
      from: '2025-03-10',
      to: '2025-03-12',
    });
  });

  it('adds up repeat stays at the same property', () => {
    const p = prepare(
      travelResponse([
        travelPart({
          type: 'hotel',
          start: '2025-01-01T15:00',
          end: '2025-01-03T10:00',
          from: ROME,
          over: { title: 'Casa' },
        }),
        travelPart({
          type: 'hotel',
          start: '2025-02-01T15:00',
          end: '2025-02-03T10:00',
          from: ROME,
          over: { title: 'Casa' },
        }),
        travelPart({
          type: 'hotel',
          start: '2025-03-01T15:00',
          end: '2025-03-04T10:00',
          from: ROME,
          over: { title: 'Villa' },
        }),
      ]),
    );
    const s = stays(p.trips, ALL);
    expect(s.mostStayed).toEqual({ name: 'Casa', nights: 4 });
    expect(s.longest?.name).toBe('Villa');
  });

  it('is empty without accommodation', () => {
    expect(stays([], ALL)).toEqual({ byKind: [], mostStayed: null, longest: null });
  });

  it('names a property from its title, its place or the type', () => {
    const p = prepare(
      travelResponse([
        travelPart({ type: 'hotel', start: '2025-01-01T15:00', from: ROME }),
        travelPart({
          type: 'hotel',
          start: '2025-01-02T15:00',
          from: null,
          over: { start_label: '' },
        }),
      ]),
    );
    expect(p.parts.map(propertyName)).toEqual(['Rome', 'Accommodation']);
  });
});

describe('mapData', () => {
  it('lists the visited countries and a pin per city', () => {
    const m = mapData(sample().trips, PAST);
    expect(m.countries).toEqual(['fr', 'us']);
    expect(m.pins).toEqual([
      { key: 'fr|paris', name: 'Paris', lat: PARIS.lat, lon: PARIS.lon, trips: 1 },
      { key: 'fr|lyon', name: 'Lyon', lat: LYON.lat, lon: LYON.lon, trips: 1 },
      { key: 'us|new york', name: 'New York', lat: NEW_YORK.lat, lon: NEW_YORK.lon, trips: 1 },
    ]);
  });

  it('has no pin for a place without a city or coordinates', () => {
    const p = prepare(
      travelResponse([
        travelPart({ type: 'dining', start: '2025-01-01T19:00', from: { ...ROME, city: '' } }),
        travelPart({
          type: 'dining',
          start: '2025-01-02T19:00',
          from: PARIS,
          over: { start_lat: undefined, start_lon: undefined },
        }),
      ]),
    );
    expect(mapData(p.trips, ALL)).toEqual({ countries: ['fr', 'it'], pins: [] });
  });
});

describe('buildReport', () => {
  const cancelled = travelPart({
    trip: 2,
    start: '2026-05-02T09:00',
    end: '2026-05-02T10:00',
    from: NEW_YORK,
    to: { ...NEW_YORK, city: 'Boston' },
    over: { status: 'cancelled' },
  });

  it('puts every figure together for the filters', () => {
    const r = buildReport(
      sample([cancelled]),
      { period: 'thisYear', when: 'past', search: '' },
      TODAY,
    );
    expect(r.range).toEqual({ from: '2026-01-01', to: TODAY });
    expect(r.trips.map((t) => t.id)).toEqual([2]);
    expect(r.searched).toHaveLength(3);
    expect(r.headline.nights).toBe(3);
    expect(r.previous?.label).toBe('on 2025');
    expect(r.previous?.headline.nights).toBe(4);
    expect(r.years.map((y) => y.year)).toEqual([2025, 2026]);
    expect(r.places.countries.map((c) => c.key)).toEqual(['us']);
    expect(r.gettingAround.modes.flight.count).toBe(2);
    expect(r.stays.byKind).toEqual([{ kind: 'Accommodation', nights: 2 }]);
    expect(r.map.countries).toEqual(['us']);
    expect(r.cancelled).toBe(1);
  });

  it('leaves out cancellations on trips the search drops, and compares nothing for all time', () => {
    const r = buildReport(
      sample([cancelled]),
      { period: 'all', when: 'past', search: 'france' },
      TODAY,
    );
    expect(r.trips.map((t) => t.id)).toEqual([1]);
    expect(r.previous).toBeNull();
    expect(r.cancelled).toBe(0);
    const kept = buildReport(
      sample([cancelled]),
      { period: 'all', when: 'past', search: 'york' },
      TODAY,
    );
    expect(kept.cancelled).toBe(1);
  });

  it('is empty for a period with nothing left in it', () => {
    const r = buildReport(sample(), { period: 'lastYear', when: 'upcoming', search: '' }, TODAY);
    expect(r.trips).toEqual([]);
    expect(r.headline).toMatchObject({ trips: 0, nights: 0, days: 0 });
    expect(r.previous).toBeNull();
  });
});
