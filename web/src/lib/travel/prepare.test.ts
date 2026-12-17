import { describe, expect, it } from 'vitest';

import {
  accommodationNights,
  prepare,
  transportNights,
  tripDays,
  tripNights,
  type PreparedTrip,
} from './prepare';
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
import type { FlightDetail } from '../../api/types';
import type { FixturePlace } from '../../test/travel-fixtures';

// Synthetic places either side of the date line.
const LOS_ANGELES: FixturePlace = {
  city: 'Los Angeles',
  country: 'us',
  lat: 33.94,
  lon: -118.41,
  tz: 'America/Los_Angeles',
};
const SYDNEY: FixturePlace = {
  city: 'Sydney',
  country: 'au',
  lat: -33.94,
  lon: 151.18,
  tz: 'Australia/Sydney',
};

function flight(status: string): FlightDetail {
  return { flight_status: status } as FlightDetail;
}

function only(trips: PreparedTrip[]): PreparedTrip {
  expect(trips).toHaveLength(1);
  return trips[0];
}

function visitKeys(t: PreparedTrip): string[] {
  return t.visits.map((v) => `${v.date} ${v.place.key}`);
}

describe('prepare: exclusions', () => {
  it('leaves out cancelled parts, cancelled flights and dismissed parts', () => {
    const p = prepare(
      travelResponse([
        travelPart({ start: '2025-03-01T09:00', end: '2025-03-01T11:00', to: PARIS }),
        travelPart({
          start: '2025-03-02T09:00',
          end: '2025-03-02T11:00',
          to: ROME,
          over: { status: 'cancelled' },
        }),
        travelPart({
          start: '2025-03-03T09:00',
          end: '2025-03-03T11:00',
          to: ROME,
          over: { flight: flight('Cancelled') },
        }),
        travelPart({
          start: '2025-03-04T09:00',
          end: '2025-03-04T11:00',
          to: ROME,
          over: { dismissed_at: '2025-02-01T00:00:00Z' },
        }),
        travelPart({
          start: '2025-03-05T09:00',
          end: '2025-03-05T11:00',
          from: PARIS,
          to: LONDON,
          over: { flight: flight('Arrived') },
        }),
      ]),
    );
    expect(p.parts).toHaveLength(2);
    // Cancellations are reported in a footnote; a dismissed part is not.
    expect(p.cancelled).toEqual([
      { date: '2025-03-02', tripId: 1 },
      { date: '2025-03-03', tripId: 1 },
    ]);
  });
});

describe('prepare: dates and trips', () => {
  it('reads dates in each end’s own zone', () => {
    const p = prepare(
      travelResponse([
        // 22:00 in London on the 1st lands at 08:00 on the 2nd in Dubai.
        travelPart({ start: '2025-03-01T22:00', end: '2025-03-02T08:00', to: DUBAI }),
      ]),
    );
    expect(p.parts[0].startDate).toBe('2025-03-01');
    expect(p.parts[0].endDate).toBe('2025-03-02');
  });

  it('uses the start date for a part without an end, and never runs backwards', () => {
    const p = prepare(
      travelResponse([
        travelPart({ type: 'dining', start: '2025-03-01T19:00', from: PARIS }),
        travelPart({
          type: 'excursion',
          start: '2025-03-04T10:00',
          end: '2025-03-02T10:00',
          from: PARIS,
        }),
      ]),
    );
    expect(p.parts.map((x) => [x.startDate, x.endDate, x.hasEnd])).toEqual([
      ['2025-03-01', '2025-03-01', false],
      ['2025-03-04', '2025-03-04', true],
    ]);
  });

  it('groups parts into trips with a span, named from the payload', () => {
    const p = prepare(
      travelResponse(
        [
          travelPart({ trip: 2, start: '2025-05-01T09:00', end: '2025-05-01T11:00', to: PARIS }),
          travelPart({
            trip: 2,
            type: 'hotel',
            start: '2025-05-01T15:00',
            end: '2025-05-04T11:00',
            from: PARIS,
          }),
          travelPart({ trip: 1, start: '2025-01-10T09:00', end: '2025-01-10T12:00', to: ROME }),
          travelPart({
            trip: 3,
            start: '2025-06-01T09:00',
            end: '2025-06-01T12:00',
            to: ROME,
            over: { status: 'cancelled' },
          }),
          travelPart({
            start: '2025-07-01T09:00',
            end: '2025-07-01T12:00',
            to: ROME,
            over: { trip_id: undefined },
          }),
        ],
        [
          { id: 1, name: 'Synthetic Rome', country_code: 'it' },
          { id: 2, name: 'Synthetic Paris' },
          { id: 3, name: 'Called off' },
        ],
      ),
    );
    // Trip 3 has nothing left once its cancellation is excluded.
    expect(p.trips.map((t) => [t.id, t.name, t.spanStart, t.spanEnd])).toEqual([
      [1, 'Synthetic Rome', '2025-01-10', '2025-01-10'],
      [2, 'Synthetic Paris', '2025-05-01', '2025-05-04'],
      [0, 'Untitled trip', '2025-07-01', '2025-07-01'],
    ]);
    expect(p.trips[0].countryCode).toBe('it');
    expect(p.tripById.get(2)?.parts).toHaveLength(2);
  });

  it('lower-cases the trip country and drops one the server could not work out', () => {
    const country = (code: string) =>
      prepare(
        travelResponse(
          [travelPart({ type: 'hotel', start: '2025-01-10T15:00' })],
          [{ id: 1, name: 'Synthetic', country_code: code }],
        ),
      ).trips[0].countryCode;
    expect(country('IT')).toBe('it');
    expect(country('zz')).toBeUndefined();
    expect(country('')).toBeUndefined();
  });
});

describe('nights', () => {
  it('counts accommodation from the check-in date up to the night before check-out', () => {
    const p = prepare(
      travelResponse([
        travelPart({
          type: 'hotel',
          start: '2025-05-01T15:00',
          end: '2025-05-04T11:00',
          from: PARIS,
        }),
        travelPart({ type: 'hotel', start: '2025-05-10T15:00', from: PARIS }),
        travelPart({
          type: 'hotel',
          start: '2025-05-12T09:00',
          end: '2025-05-12T17:00',
          from: PARIS,
        }),
        travelPart({
          type: 'dining',
          start: '2025-05-13T19:00',
          from: PARIS,
        }),
      ]),
    );
    expect(p.parts.map(accommodationNights)).toEqual([
      ['2025-05-01', '2025-05-02', '2025-05-03'],
      ['2025-05-10'],
      [],
      [],
    ]);
  });

  it('counts overnight transport from its start date to the night before it arrives', () => {
    const p = prepare(
      travelResponse([
        travelPart({ start: '2025-05-01T21:00', end: '2025-05-02T11:00', to: NEW_YORK }),
        travelPart({ start: '2025-05-03T09:00', end: '2025-05-03T11:00', to: PARIS }),
        travelPart({ start: '2025-05-04T09:00', to: PARIS }),
        travelPart({
          type: 'hotel',
          start: '2025-05-01T15:00',
          end: '2025-05-04T11:00',
          from: PARIS,
        }),
      ]),
    );
    // Sorted by start: the stay's check-in comes before the evening flight.
    expect(p.parts.map(transportNights)).toEqual([[], ['2025-05-01'], [], []]);
  });

  it('counts a trip’s nights from its first date to the night before its last', () => {
    const p = prepare(
      travelResponse([
        travelPart({ start: '2025-05-01T09:00', end: '2025-05-01T11:00', to: PARIS }),
        travelPart({ start: '2025-05-04T09:00', end: '2025-05-04T11:00', from: PARIS, to: LONDON }),
      ]),
    );
    expect(tripNights(only(p.trips))).toEqual(['2025-05-01', '2025-05-02', '2025-05-03']);
  });

  it('skips the date lost crossing the date line eastwards', () => {
    // Monday 23:00 in Los Angeles to Wednesday 07:00 in Sydney: one night
    // on board, and the Tuesday never happens.
    const p = prepare(
      travelResponse([
        travelPart({
          start: '2025-05-05T23:00',
          end: '2025-05-07T07:00',
          from: LOS_ANGELES,
          to: SYDNEY,
        }),
        travelPart({
          type: 'hotel',
          start: '2025-05-07T15:00',
          end: '2025-05-09T10:00',
          from: SYDNEY,
        }),
      ]),
    );
    const t = only(p.trips);
    expect(transportNights(t.parts[0])).toEqual(['2025-05-05']);
    expect(tripNights(t)).toEqual(['2025-05-05', '2025-05-07', '2025-05-08']);
    expect(tripDays(t)).toEqual(['2025-05-05', '2025-05-07', '2025-05-08', '2025-05-09']);
  });
});

describe('visits', () => {
  it('counts a single-place part at its start, and at its end when that differs', () => {
    const p = prepare(
      travelResponse([
        travelPart({
          type: 'hotel',
          start: '2025-05-01T15:00',
          end: '2025-05-02T10:00',
          from: PARIS,
        }),
        travelPart({
          type: 'vehicle_hire',
          start: '2025-05-02T11:00',
          end: '2025-05-05T11:00',
          from: PARIS,
          to: LYON,
        }),
      ]),
    );
    expect(visitKeys(only(p.trips))).toEqual([
      '2025-05-01 fr|paris',
      '2025-05-02 fr|paris',
      '2025-05-05 fr|lyon',
    ]);
  });

  it('counts transport at its arrival only, never at its departure', () => {
    const p = prepare(
      travelResponse([
        travelPart({
          type: 'hotel',
          start: '2025-04-30T15:00',
          end: '2025-05-01T08:00',
          from: LYON,
        }),
        travelPart({
          type: 'train',
          start: '2025-05-01T09:00',
          end: '2025-05-01T11:00',
          from: LYON,
          to: PARIS,
        }),
      ]),
    );
    expect(visitKeys(only(p.trips))).toEqual(['2025-04-30 fr|lyon', '2025-05-01 fr|paris']);
  });

  it('does not count a connection, the trip’s origin, or an end without a country', () => {
    const p = prepare(
      travelResponse([
        travelPart({ start: '2025-05-01T07:00', end: '2025-05-01T14:00', to: DUBAI }),
        // Leaves Dubai under six hours after landing: a connection.
        travelPart({ start: '2025-05-01T19:00', end: '2025-05-02T05:00', from: DUBAI, to: ROME }),
        travelPart({ type: 'meeting', start: '2025-05-02T10:00', from: ROME }),
        travelPart({
          start: '2025-05-03T10:00',
          end: '2025-05-03T12:00',
          from: ROME,
          to: { ...PARIS, country: '' },
        }),
        travelPart({ start: '2025-05-04T10:00', end: '2025-05-04T11:00', from: PARIS, to: LONDON }),
      ]),
    );
    expect(visitKeys(only(p.trips))).toEqual(['2025-05-02 it|rome', '2025-05-02 it|rome']);
  });

  it('counts a stop when there is something planned there, or a long wait', () => {
    const p = prepare(
      travelResponse([
        travelPart({ trip: 1, start: '2025-05-01T07:00', end: '2025-05-01T14:00', to: DUBAI }),
        travelPart({ trip: 1, type: 'dining', start: '2025-05-01T15:00', from: DUBAI }),
        travelPart({
          trip: 1,
          start: '2025-05-01T19:00',
          end: '2025-05-02T05:00',
          from: DUBAI,
          to: ROME,
        }),
        travelPart({ trip: 2, start: '2025-06-01T07:00', end: '2025-06-01T14:00', to: DUBAI }),
        travelPart({
          trip: 2,
          start: '2025-06-01T21:00',
          end: '2025-06-02T05:00',
          from: DUBAI,
          to: ROME,
        }),
      ]),
    );
    expect(visitKeys(p.trips[0])).toEqual([
      '2025-05-01 ae|dubai',
      '2025-05-01 ae|dubai',
      '2025-05-02 it|rome',
    ]);
    expect(visitKeys(p.trips[1])).toEqual(['2025-06-01 ae|dubai', '2025-06-02 it|rome']);
  });

  it('a plan elsewhere during a connection does not break it', () => {
    const p = prepare(
      travelResponse([
        travelPart({ start: '2025-05-01T07:00', end: '2025-05-01T14:00', to: DUBAI }),
        // A call with no place recorded, whilst waiting for the next flight.
        travelPart({ type: 'meeting', start: '2025-05-01T15:00', from: null }),
        travelPart({ start: '2025-05-01T19:00', end: '2025-05-02T05:00', from: DUBAI, to: ROME }),
      ]),
    );
    expect(visitKeys(only(p.trips))).toEqual(['2025-05-02 it|rome']);
  });

  it('a place with only a country still counts, keyed by the country', () => {
    const p = prepare(
      travelResponse([
        travelPart({ type: 'excursion', start: '2025-05-01T10:00', from: { ...ROME, city: '' } }),
        travelPart({
          type: 'event',
          start: '2025-05-02T10:00',
          from: null,
          over: { start_lat: undefined, start_lon: undefined },
        }),
      ]),
    );
    const t = only(p.trips);
    expect(visitKeys(t)).toEqual(['2025-05-01 it|']);
    expect(t.visits[0].place).toMatchObject({ city: '', country: 'it', lat: 41.8, lon: 12.25 });
  });

  it('counts a stay on every one of its nights', () => {
    const p = prepare(
      travelResponse([
        travelPart({
          type: 'hotel',
          start: '2025-12-30T15:00',
          end: '2026-01-02T11:00',
          from: PARIS,
        }),
      ]),
    );
    expect(visitKeys(only(p.trips))).toEqual([
      '2025-12-30 fr|paris',
      '2025-12-31 fr|paris',
      '2026-01-01 fr|paris',
    ]);
  });

  it('takes the trip’s origin from its first journey, after a stay', () => {
    const p = prepare(
      travelResponse([
        travelPart({
          type: 'hotel',
          start: '2025-05-01T20:00',
          end: '2025-05-02T05:00',
          from: LONDON,
        }),
        travelPart({ start: '2025-05-02T07:00', end: '2025-05-02T09:30', to: PARIS }),
        travelPart({ start: '2025-05-05T18:00', end: '2025-05-05T18:30', from: PARIS, to: LONDON }),
      ]),
    );
    expect(visitKeys(only(p.trips))).toEqual(['2025-05-01 gb|london', '2025-05-02 fr|paris']);
  });

  it('takes the origin from the last journey when the first has no start place', () => {
    // A taxi from an unrecorded pickup to the airport, two nights away, then a
    // taxi home: home is where the last journey ends, not the airport city.
    const p = prepare(
      travelResponse([
        travelPart({
          type: 'ground',
          start: '2025-06-01T05:00',
          end: '2025-06-01T07:00',
          from: null,
          to: PARIS,
        }),
        travelPart({ start: '2025-06-01T09:00', end: '2025-06-01T11:00', from: PARIS, to: ROME }),
        travelPart({
          type: 'hotel',
          start: '2025-06-01T15:00',
          end: '2025-06-03T11:00',
          from: ROME,
        }),
        travelPart({ start: '2025-06-03T13:00', end: '2025-06-03T15:00', from: ROME, to: PARIS }),
        travelPart({
          type: 'ground',
          start: '2025-06-03T16:00',
          end: '2025-06-03T19:00',
          from: PARIS,
          to: LYON,
        }),
      ]),
    );
    const t = only(p.trips);
    expect(visitKeys(t)).toEqual([
      '2025-06-01 it|rome',
      '2025-06-01 it|rome',
      '2025-06-02 it|rome',
    ]);
  });

  it('takes the origin from the last known arrival when the taxis have no places', () => {
    // Taxis with no addresses either way: home is where the flight home lands.
    const p = prepare(
      travelResponse([
        travelPart({
          type: 'ground',
          start: '2025-07-01T05:00',
          end: '2025-07-01T06:00',
          from: null,
        }),
        travelPart({ start: '2025-07-01T08:00', end: '2025-07-01T10:15', from: LONDON, to: PARIS }),
        travelPart({ start: '2025-07-03T18:00', end: '2025-07-03T18:30', from: PARIS, to: LONDON }),
        travelPart({
          type: 'ground',
          start: '2025-07-03T19:00',
          end: '2025-07-03T20:00',
          from: null,
        }),
      ]),
    );
    expect(visitKeys(only(p.trips))).toEqual(['2025-07-01 fr|paris']);
  });

  it('treats the last known arrival as home even when the trip ends elsewhere', () => {
    // A one-way trip with no start place loses its final arrival as a visit.
    const p = prepare(
      travelResponse([
        travelPart({
          type: 'ground',
          start: '2025-07-01T05:00',
          end: '2025-07-01T06:00',
          from: null,
        }),
        travelPart({ start: '2025-07-01T08:00', end: '2025-07-01T10:15', from: LONDON, to: PARIS }),
        travelPart({ start: '2025-07-03T18:00', end: '2025-07-03T20:00', from: PARIS, to: ROME }),
        travelPart({
          type: 'ground',
          start: '2025-07-03T21:00',
          end: '2025-07-03T22:00',
          from: null,
        }),
      ]),
    );
    expect(visitKeys(only(p.trips))).toEqual(['2025-07-01 fr|paris']);
  });

  it('counts the end of a lone journey with no start place', () => {
    const p = prepare(
      travelResponse([
        travelPart({
          type: 'ground',
          start: '2025-06-01T05:00',
          end: '2025-06-01T07:00',
          from: null,
          to: PARIS,
        }),
      ]),
    );
    expect(visitKeys(only(p.trips))).toEqual(['2025-06-01 fr|paris']);
  });

  it('ends a stay with no end place where it started', () => {
    const p = prepare(
      travelResponse([
        travelPart({
          type: 'hotel',
          start: '2026-05-01T15:00',
          end: '2026-05-04T11:00',
          from: PARIS,
          to: null,
        }),
        travelPart({
          type: 'ground',
          start: '2026-05-04T12:00',
          end: '2026-05-04T13:00',
          from: PARIS,
          to: null,
        }),
      ]),
    );
    const [hotel, taxi] = only(p.trips).parts;
    expect(hotel.to).toEqual(hotel.from);
    expect(taxi.to).toBeNull();
  });

  it('lower-cases country codes', () => {
    const p = prepare(
      travelResponse([
        travelPart({ type: 'dining', start: '2025-05-01T10:00', from: { ...ROME, country: 'IT' } }),
      ]),
    );
    expect(visitKeys(only(p.trips))).toEqual(['2025-05-01 it|rome']);
  });
});
