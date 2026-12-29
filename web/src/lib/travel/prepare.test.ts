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
  ZAGREB,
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

describe('visits: arriving home', () => {
  const countryOnly = (place: FixturePlace): FixturePlace => ({ ...place, city: '' });

  // Day trips by train from a city and back, numbered from `trip`.
  function dayTrips(home: FixturePlace, away: FixturePlace, year: number, trip: number, n = 3) {
    return Array.from({ length: n }, (_, i) => {
      const day = `${year}-0${i + 1}-10`;
      const leg = { trip: trip + i, type: 'train' as const };
      return [
        travelPart({ ...leg, start: `${day}T08:00`, end: `${day}T10:00`, from: home, to: away }),
        travelPart({ ...leg, start: `${day}T18:00`, end: `${day}T20:00`, from: away, to: home }),
      ];
    }).flat();
  }

  function visitsOf(parts: ReturnType<typeof travelPart>[], trip = 1): string[] {
    const t = prepare(travelResponse(parts)).tripById.get(trip);
    expect(t).toBeDefined();
    return visitKeys(t as PreparedTrip);
  }

  // Out by air, then home by air and a bus, as trip 1.
  function trip(start: FixturePlace, end: FixturePlace) {
    return [
      travelPart({
        type: 'ground',
        start: '2025-05-01T06:00',
        end: '2025-05-01T07:00',
        from: start,
        to: PARIS,
      }),
      travelPart({ start: '2025-05-01T09:00', end: '2025-05-01T11:00', from: PARIS, to: ROME }),
      travelPart({ start: '2025-05-04T09:00', end: '2025-05-04T11:00', from: ROME, to: PARIS }),
      travelPart({
        type: 'ground',
        start: '2025-05-04T12:00',
        end: '2025-05-04T14:00',
        from: PARIS,
        to: end,
      }),
    ];
  }

  it('is not a visit when only the country is known at one end', () => {
    expect(visitsOf(trip(ZAGREB, countryOnly(ZAGREB)))).toEqual(['2025-05-01 it|rome']);
    expect(visitsOf(trip(countryOnly(ZAGREB), ZAGREB))).toEqual(['2025-05-01 it|rome']);
  });

  it('is a visit when the trip ends in another country, or another known city', () => {
    expect(visitsOf(trip(ZAGREB, countryOnly(LONDON)))).toContain('2025-05-04 gb|');
    // Home is known to be Lyon, so Paris is somewhere else in France.
    expect(
      visitsOf([
        ...dayTrips(LYON, ROME, 2025, 10),
        travelPart({
          type: 'train',
          start: '2025-05-01T06:00',
          end: '2025-05-01T12:00',
          from: countryOnly(LYON),
          to: ROME,
        }),
        travelPart({
          type: 'train',
          start: '2025-05-04T06:00',
          end: '2025-05-04T12:00',
          from: ROME,
          to: PARIS,
        }),
      ]),
    ).toEqual(['2025-05-01 it|rome', '2025-05-04 fr|paris']);
  });

  it('counts a lone journey within the home country', () => {
    expect(
      visitsOf([
        travelPart({
          type: 'train',
          start: '2025-05-01T06:00',
          end: '2025-05-01T08:00',
          from: LYON,
          to: countryOnly(PARIS),
        }),
      ]),
    ).toEqual(['2025-05-01 fr|']);
  });

  // The first recorded journey is the flight, but the last is the bus home.
  const fromTheAirport = trip(ZAGREB, ZAGREB).slice(1);

  it('is not a visit to the city most trips start from or end in', () => {
    expect(visitsOf([...dayTrips(ZAGREB, LYON, 2025, 10), ...fromTheAirport])).toEqual([
      '2025-05-01 it|rome',
    ]);
    // Only the way home was recorded.
    expect(visitsOf([...dayTrips(ZAGREB, LYON, 2025, 10), fromTheAirport[2]])).toEqual([]);
  });

  it('needs enough trips around that time, and one city that stands out', () => {
    const counted = '2025-05-04 hr|zagreb';
    expect(visitsOf([...dayTrips(ZAGREB, LYON, 2025, 10, 1), ...fromTheAirport])).toContain(
      counted,
    );
    expect(visitsOf([...dayTrips(ZAGREB, LYON, 2022, 10), ...fromTheAirport])).toContain(counted);
    expect(
      visitsOf([
        ...dayTrips(ZAGREB, LYON, 2025, 10),
        ...dayTrips(LONDON, LYON, 2025, 20, 4),
        ...fromTheAirport,
      ]),
    ).toContain(counted);
  });

  it('does not take an airport city for home', () => {
    const flights = dayTrips(LONDON, ROME, 2025, 10).map((p) => ({
      ...p,
      type: 'flight' as const,
    }));
    const toLondon = travelPart({
      type: 'train',
      start: '2025-05-01T08:00',
      end: '2025-05-01T10:00',
      from: LYON,
      to: LONDON,
    });
    expect(visitsOf([...flights, toLondon])).toEqual(['2025-05-01 gb|london']);
  });

  it('does not take a city visited by train for home when most trips are by air', () => {
    const flights = dayTrips(ROME, PARIS, 2025, 20, 4).map((p) => ({
      ...p,
      type: 'flight' as const,
    }));
    const toZagreb = travelPart({
      start: '2025-05-01T08:00',
      end: '2025-05-01T10:00',
      from: ROME,
      to: ZAGREB,
    });
    expect(visitsOf([...dayTrips(ZAGREB, LYON, 2025, 10), ...flights, toZagreb])).toEqual([
      '2025-05-01 hr|zagreb',
    ]);
  });

  it('does not count a hire car collected at home, only where it is left', () => {
    const hire = (to: FixturePlace) =>
      travelPart({
        type: 'vehicle_hire',
        start: '2025-05-01T09:00',
        end: '2025-05-04T09:00',
        from: ZAGREB,
        to,
      });
    const usual = dayTrips(ZAGREB, LYON, 2025, 10);
    expect(visitsOf([...usual, hire(ZAGREB)])).toEqual([]);
    expect(visitsOf([...usual, hire(ROME)])).toEqual(['2025-05-04 it|rome']);
  });

  it('still counts a stay in the home city', () => {
    const stay = travelPart({
      type: 'hotel',
      start: '2025-05-01T15:00',
      end: '2025-05-02T10:00',
      from: ZAGREB,
    });
    expect(visitsOf([...dayTrips(ZAGREB, LYON, 2025, 10), stay])).toEqual(['2025-05-01 hr|zagreb']);
  });
});
