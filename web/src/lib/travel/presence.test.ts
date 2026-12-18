import { describe, expect, it } from 'vitest';

import {
  DUBAI,
  LONDON,
  NEW_YORK,
  PARIS,
  ROME,
  ZAGREB,
  travelPart,
  travelResponse,
} from '../../test/travel-fixtures';
import { countryName } from './countries';
import { headline } from './figures';
import { prepare } from './prepare';
import {
  SCHENGEN,
  csvFilename,
  daysPerCountry,
  inSchengen,
  presenceByDate,
  schengenCheck,
  schengenDays,
  toCSV,
} from './presence';

const ALL = { from: null, to: null };

// London to Paris by train, three nights there, a day with nothing recorded,
// then an overnight flight from London to New York and home. The flight leaves
// from another country than the train arrived in, so the day in between is not
// inferred.
function sample() {
  return prepare(
    travelResponse([
      travelPart({
        type: 'train',
        start: '2025-04-01T09:00',
        end: '2025-04-01T12:30',
        from: LONDON,
        to: PARIS,
      }),
      travelPart({
        type: 'hotel',
        start: '2025-04-01T15:00',
        end: '2025-04-04T11:00',
        from: PARIS,
      }),
      travelPart({
        start: '2025-04-06T22:00',
        end: '2025-04-07T01:00',
        from: LONDON,
        to: NEW_YORK,
      }),
      travelPart({
        start: '2025-04-08T18:00',
        end: '2025-04-09T06:00',
        from: NEW_YORK,
        to: LONDON,
      }),
    ]),
  );
}

describe('presenceByDate', () => {
  it('places each day in the countries the plans put you in', () => {
    const p = presenceByDate(sample().trips);
    const at = (d: string) => [...(p.get(d)?.countries ?? [])].sort();
    expect(at('2025-04-01')).toEqual(['fr', 'gb']);
    expect(at('2025-04-02')).toEqual(['fr']);
    expect(at('2025-04-04')).toEqual(['fr']);
    // Nothing recorded on the 5th; the flight's middle dates are not covered.
    expect(at('2025-04-05')).toEqual([]);
    expect(at('2025-04-06')).toEqual(['gb']);
    expect(p.get('2025-04-06')?.source).toBe('plan');
    expect(at('2025-04-07')).toEqual(['us']);
    expect(at('2025-04-09')).toEqual(['gb']);
  });

  it('covers every day of a stay with only a start place, the last day included', () => {
    const trips = prepare(
      travelResponse([
        travelPart({
          type: 'hotel',
          start: '2026-05-01T15:00',
          end: '2026-05-04T11:00',
          from: PARIS,
          to: null,
        }),
      ]),
    ).trips;
    const p = presenceByDate(trips);
    for (const d of ['2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04']) {
      expect([...(p.get(d)?.countries ?? [])]).toEqual(['fr']);
    }
    const days = daysPerCountry(trips, ALL);
    expect(days.countries).toEqual([{ code: 'fr', name: 'France', days: 4 }]);
    expect(days.unknownDays).toBe(0);
    expect(schengenCheck(trips, ALL)?.asAt).toEqual({ date: '2026-05-04', count: 4 });
  });

  it('skips an end with no country', () => {
    const p = prepare(
      travelResponse([
        travelPart({ type: 'dining', start: '2025-04-01T19:00', from: null }),
        travelPart({
          type: 'vehicle_hire',
          start: '2025-04-02T09:00',
          end: '2025-04-04T09:00',
          from: null,
          to: ROME,
        }),
      ]),
    );
    const p2 = presenceByDate(p.trips);
    expect(p2.get('2025-04-01')).toBeUndefined();
    expect(p2.get('2025-04-03')).toBeUndefined();
    expect([...(p2.get('2025-04-04')?.countries ?? [])]).toEqual(['it']);
  });
});

describe('daysPerCountry', () => {
  it('counts days per country and the days with no location', () => {
    const d = daysPerCountry(sample().trips, ALL);
    expect(d.countries).toEqual([
      { code: 'fr', name: 'France', days: 4 },
      { code: 'gb', name: 'United Kingdom', days: 3 },
      { code: 'us', name: 'United States', days: 2 },
    ]);
    expect(d.unknownDays).toBe(1);
    expect(d.inferredDays).toBe(0);
    expect(d.rows.slice(0, 3)).toEqual([
      { date: '2025-04-01', code: 'fr', source: 'plan' },
      { date: '2025-04-01', code: 'gb', source: 'plan' },
      { date: '2025-04-02', code: 'fr', source: 'plan' },
    ]);
    expect(d.rows).toContainEqual({ date: '2025-04-05', code: null, source: null });
  });

  it('keeps to the range', () => {
    const d = daysPerCountry(sample().trips, { from: '2025-04-05', to: '2025-04-06' });
    expect(d.countries).toEqual([{ code: 'gb', name: 'United Kingdom', days: 1 }]);
    expect(d.unknownDays).toBe(1);
    expect(d.rows).toHaveLength(2);
  });
});

describe('inferred days', () => {
  const at = (p: ReturnType<typeof presenceByDate>, d: string) => {
    const day = p.get(d);
    return day ? [day.source, ...[...day.countries].sort()] : [];
  };

  it('counts the days between journeys that arrive in and leave from the same country', () => {
    const trips = prepare(
      travelResponse([
        travelPart({ start: '2025-05-01T08:00', end: '2025-05-01T11:00', from: LONDON, to: ROME }),
        travelPart({ start: '2025-05-05T12:00', end: '2025-05-05T14:00', from: ROME, to: LONDON }),
      ]),
    ).trips;
    const p = presenceByDate(trips);
    expect(at(p, '2025-05-01')).toEqual(['plan', 'gb', 'it']);
    for (const d of ['2025-05-02', '2025-05-03', '2025-05-04']) {
      expect(at(p, d)).toEqual(['between journeys', 'it']);
    }
    expect(at(p, '2025-05-05')).toEqual(['plan', 'gb', 'it']);
    const days = daysPerCountry(trips, ALL);
    expect(days.countries).toEqual([
      { code: 'it', name: 'Italy', days: 5 },
      { code: 'gb', name: 'United Kingdom', days: 2 },
    ]);
    expect(days.unknownDays).toBe(0);
    expect(days.inferredDays).toBe(3);
    expect(days.rows).toContainEqual({
      date: '2025-05-03',
      code: 'it',
      source: 'between journeys',
    });
    // The Schengen count agrees with the days in Italy.
    const check = schengenCheck(trips, ALL);
    expect(check?.asAt).toEqual({ date: '2025-05-05', count: 5 });
    expect(check?.inferredDays).toBe(3);
    expect(toCSV(days)).toContain('2025-05-03,it,Italy,between journeys\r\n');
  });

  it('leaves the days alone when the next journey leaves from another country or an end is unknown', () => {
    const other = prepare(
      travelResponse([
        travelPart({ start: '2025-05-01T08:00', end: '2025-05-01T11:00', from: LONDON, to: ROME }),
        travelPart({ start: '2025-05-05T12:00', end: '2025-05-05T13:00', from: PARIS, to: LONDON }),
      ]),
    ).trips;
    expect(presenceByDate(other).has('2025-05-03')).toBe(false);
    expect(daysPerCountry(other, ALL).unknownDays).toBe(3);

    const unknownEnd = prepare(
      travelResponse([
        travelPart({ start: '2025-05-01T08:00', end: '2025-05-01T11:00', from: LONDON, to: null }),
        travelPart({ start: '2025-05-05T12:00', end: '2025-05-05T14:00', from: ROME, to: LONDON }),
      ]),
    ).trips;
    expect(presenceByDate(unknownEnd).has('2025-05-03')).toBe(false);
  });

  it('only fills gaps within one trip', () => {
    const trips = prepare(
      travelResponse([
        travelPart({
          trip: 1,
          start: '2025-05-01T08:00',
          end: '2025-05-01T11:00',
          from: LONDON,
          to: ROME,
        }),
        travelPart({
          trip: 2,
          start: '2025-05-05T12:00',
          end: '2025-05-05T14:00',
          from: ROME,
          to: LONDON,
        }),
      ]),
    ).trips;
    expect(presenceByDate(trips).has('2025-05-03')).toBe(false);
  });

  // An outer trip from London to Paris and back, with a trip from Paris to
  // somewhere else and back recorded inside its gap.
  function nested(away: typeof ROME) {
    return prepare(
      travelResponse([
        travelPart({
          trip: 1,
          start: '2025-05-01T08:00',
          end: '2025-05-01T10:30',
          from: LONDON,
          to: PARIS,
        }),
        travelPart({
          trip: 2,
          start: '2025-05-04T09:00',
          end: '2025-05-04T11:00',
          from: PARIS,
          to: away,
        }),
        travelPart({
          trip: 2,
          start: '2025-05-07T12:00',
          end: '2025-05-07T14:00',
          from: away,
          to: PARIS,
        }),
        travelPart({
          trip: 1,
          start: '2025-05-10T18:00',
          end: '2025-05-10T18:30',
          from: PARIS,
          to: LONDON,
        }),
      ]),
    ).trips;
  }

  it('does not count a trip inside another trip’s gap twice', () => {
    const trips = nested(ROME);
    const p = presenceByDate(trips);
    expect(at(p, '2025-05-03')).toEqual(['between journeys', 'fr']);
    expect(at(p, '2025-05-05')).toEqual(['between journeys', 'it']);
    expect(at(p, '2025-05-06')).toEqual(['between journeys', 'it']);
    expect(at(p, '2025-05-08')).toEqual(['between journeys', 'fr']);
    const days = daysPerCountry(trips, ALL);
    expect(days.countries).toEqual([
      { code: 'fr', name: 'France', days: 8 },
      { code: 'it', name: 'Italy', days: 4 },
      { code: 'gb', name: 'United Kingdom', days: 2 },
    ]);
    expect(days.inferredDays).toBe(6);
  });

  it('leaves a trip outside the Schengen area inside another’s gap out of the Schengen count', () => {
    const trips = nested(DUBAI);
    const p = presenceByDate(trips);
    expect(at(p, '2025-05-05')).toEqual(['between journeys', 'ae']);
    expect(at(p, '2025-05-06')).toEqual(['between journeys', 'ae']);
    const days = daysPerCountry(trips, ALL);
    expect(days.countries.find((c) => c.code === 'fr')?.days).toBe(8);
    // 1 to 4 May and 7 to 10 May in France; never 5 or 6 May.
    expect(schengenCheck(trips, ALL)?.asAt).toEqual({ date: '2025-05-10', count: 8 });
  });

  it('infers a stretch cut by another trip only when its ends match across trips', () => {
    const trips = prepare(
      travelResponse([
        travelPart({
          trip: 1,
          start: '2025-05-01T08:00',
          end: '2025-05-01T10:30',
          from: LONDON,
          to: PARIS,
        }),
        // Trip 2 leaves from Rome, so 2 and 3 May are not inferred.
        travelPart({
          trip: 2,
          start: '2025-05-04T09:00',
          end: '2025-05-04T11:00',
          from: ROME,
          to: PARIS,
        }),
        travelPart({
          trip: 1,
          start: '2025-05-07T18:00',
          end: '2025-05-07T18:30',
          from: PARIS,
          to: LONDON,
        }),
      ]),
    ).trips;
    const p = presenceByDate(trips);
    expect(at(p, '2025-05-02')).toEqual([]);
    expect(at(p, '2025-05-05')).toEqual(['between journeys', 'fr']);
  });

  it('lets a plan with a place take precedence on a day between journeys', () => {
    const trips = prepare(
      travelResponse([
        travelPart({ start: '2025-05-01T08:00', end: '2025-05-01T11:00', from: LONDON, to: ROME }),
        travelPart({ type: 'dining', start: '2025-05-03T19:00', from: ZAGREB }),
        travelPart({ start: '2025-05-05T12:00', end: '2025-05-05T14:00', from: ROME, to: LONDON }),
      ]),
    ).trips;
    const p = presenceByDate(trips);
    expect(at(p, '2025-05-02')).toEqual(['between journeys', 'it']);
    expect(at(p, '2025-05-03')).toEqual(['plan', 'hr']);
    expect(at(p, '2025-05-04')).toEqual(['between journeys', 'it']);
    expect(daysPerCountry(trips, ALL).inferredDays).toBe(2);
  });

  it('places a plan with no place in the trip’s country, but never over a known place', () => {
    const trips = prepare(
      travelResponse(
        [
          travelPart({
            start: '2025-06-01T08:00',
            end: '2025-06-01T10:30',
            from: LONDON,
            to: PARIS,
          }),
          travelPart({
            type: 'hotel',
            start: '2025-06-01T15:00',
            end: '2025-06-04T11:00',
            from: null,
          }),
          travelPart({ type: 'ground', start: '2025-06-06T09:00', from: null, to: null }),
        ],
        [{ id: 1, name: 'Trip 1', country_code: 'FR' }],
      ),
    ).trips;
    const p = presenceByDate(trips);
    expect(at(p, '2025-06-01')).toEqual(['plan', 'fr', 'gb']);
    for (const d of ['2025-06-02', '2025-06-03', '2025-06-04', '2025-06-06']) {
      expect(at(p, d)).toEqual(['trip country', 'fr']);
    }
    const days = daysPerCountry(trips, ALL);
    expect(days.inferredDays).toBe(4);
    // 5 June has nothing at all.
    expect(days.unknownDays).toBe(1);
    expect(days.rows).toContainEqual({ date: '2025-06-02', code: 'fr', source: 'trip country' });
  });

  it('prefers the days between journeys to the trip’s country', () => {
    const trips = prepare(
      travelResponse(
        [
          travelPart({
            start: '2025-07-01T08:00',
            end: '2025-07-01T11:00',
            from: LONDON,
            to: ROME,
          }),
          travelPart({
            type: 'hotel',
            start: '2025-07-01T15:00',
            end: '2025-07-04T11:00',
            from: null,
          }),
          travelPart({
            start: '2025-07-05T12:00',
            end: '2025-07-05T14:00',
            from: ROME,
            to: LONDON,
          }),
        ],
        [{ id: 1, name: 'Trip 1', country_code: 'fr' }],
      ),
    ).trips;
    const p = presenceByDate(trips);
    for (const d of ['2025-07-02', '2025-07-03', '2025-07-04']) {
      expect(at(p, d)).toEqual(['between journeys', 'it']);
    }
  });

  it('ignores a trip country the server could not work out', () => {
    const trips = prepare(
      travelResponse(
        [
          travelPart({
            type: 'hotel',
            start: '2025-06-01T15:00',
            end: '2025-06-03T11:00',
            from: null,
          }),
        ],
        [{ id: 1, name: 'Trip 1', country_code: 'zz' }],
      ),
    ).trips;
    expect(presenceByDate(trips).size).toBe(0);
    expect(daysPerCountry(trips, ALL).unknownDays).toBe(3);
  });
});

describe('Schengen', () => {
  it('knows each member’s joining date', () => {
    expect(inSchengen('fr', '1990-01-01')).toBe(true);
    expect(inSchengen('hr', '2022-12-31')).toBe(false);
    expect(inSchengen('hr', '2023-01-01')).toBe(true);
    expect(inSchengen('ro', '2024-03-30')).toBe(false);
    expect(inSchengen('bg', '2024-03-31')).toBe(true);
    expect(inSchengen('cy', '2026-12-01')).toBe(false);
    expect(inSchengen('gb', '2025-01-01')).toBe(false);
    expect(Object.keys(SCHENGEN)).toHaveLength(29);
  });

  it('collects the dates spent in a member state', () => {
    const p = prepare(
      travelResponse([
        travelPart({
          type: 'hotel',
          start: '2022-12-30T15:00',
          end: '2023-01-02T11:00',
          from: ZAGREB,
        }),
      ]),
    );
    expect([...schengenDays(presenceByDate(p.trips))].sort()).toEqual(['2023-01-01', '2023-01-02']);
  });

  it('counts the 180 days to each date, and finds the highest', () => {
    const stays = [
      // 60 days in Rome, then 40 more after a short break, all within 180.
      travelPart({ type: 'hotel', start: '2025-01-01T15:00', end: '2025-03-01T11:00', from: ROME }),
      travelPart({ type: 'hotel', start: '2025-03-10T15:00', end: '2025-04-18T11:00', from: ROME }),
      travelPart({
        type: 'hotel',
        start: '2025-08-01T15:00',
        end: '2025-08-03T11:00',
        from: DUBAI,
      }),
    ];
    const trips = prepare(travelResponse(stays)).trips;
    const check = schengenCheck(trips, { from: '2025-01-01', to: '2025-12-31' });
    expect(check).not.toBeNull();
    expect(check?.peak).toEqual({ date: '2025-04-18', count: 100 });
    // By 31 December, 180 days back reaches 5 July: no Schengen days left.
    expect(check?.asAt).toEqual({ date: '2025-12-31', count: 0 });
    expect(check?.over).toBe(true);

    // Days before the range still count towards its first dates.
    const march = schengenCheck(trips, { from: '2025-03-05', to: '2025-03-06' });
    expect(march?.asAt).toEqual({ date: '2025-03-06', count: 60 });
    expect(march?.peak).toEqual({ date: '2025-03-05', count: 60 });

    const early = schengenCheck(trips, { from: '2025-01-01', to: '2025-02-01' });
    expect(early?.asAt).toEqual({ date: '2025-02-01', count: 32 });
    expect(early?.over).toBe(false);
  });

  it('counts all 180 days of the window, the earliest included', () => {
    const trips = prepare(
      travelResponse([
        travelPart({
          type: 'hotel',
          start: '2026-01-01T15:00',
          end: '2026-07-31T11:00',
          from: ROME,
        }),
      ]),
    ).trips;
    expect(schengenCheck(trips, { from: '2026-06-30', to: '2026-06-30' })?.asAt).toEqual({
      date: '2026-06-30',
      count: 180,
    });
  });

  it('uses the data’s own dates for an open-ended range', () => {
    const trips = sample().trips;
    const check = schengenCheck(trips, ALL);
    expect(check?.asAt).toEqual({ date: '2025-04-09', count: 4 });
    expect(check?.peak).toEqual({ date: '2025-04-04', count: 4 });
    expect(check?.inferredDays).toBe(0);
    // 5 April has nothing placing you anywhere.
    expect(check?.unknownDays).toBe(1);
  });

  it('counts only the unplaced trip days inside the last 180-day window', () => {
    const trips = sample().trips;
    // 5 April 2025 falls in the window to 30 September, not the one to 31 December.
    expect(schengenCheck(trips, { from: '2025-09-30', to: '2025-09-30' })?.unknownDays).toBe(1);
    expect(schengenCheck(trips, { from: '2025-12-31', to: '2025-12-31' })?.unknownDays).toBe(0);
    // Nor does a day after the window's end count.
    expect(schengenCheck(trips, { from: '2025-04-04', to: '2025-04-04' })?.unknownDays).toBe(0);
  });

  it('has nothing to report with no travel', () => {
    expect(schengenCheck([], ALL)).toBeNull();
  });
});

describe('CSV', () => {
  it('states the rule and the caveat, then a row per country per day', () => {
    const csv = toCSV(daysPerCountry(sample().trips, { from: '2025-04-04', to: '2025-04-05' }));
    const lines = csv.split('\r\n');
    expect(lines[0]).toMatch(/^"Each day counts in every country/);
    expect(lines[1]).toMatch(/not legal or tax advice/);
    expect(lines.slice(2)).toEqual([
      'date,country_code,country,source',
      '2025-04-04,fr,France,plan',
      '2025-04-05,,no location recorded,',
      '',
    ]);
  });

  it('quotes fields that need it', () => {
    const csv = toCSV({
      countries: [],
      unknownDays: 0,
      inferredDays: 1,
      rows: [{ date: '2025-01-01', code: 'xk', source: 'between journeys' }],
    });
    expect(csv).toContain('2025-01-01,xk,Kosovo,between journeys');
    const odd = toCSV({
      countries: [],
      unknownDays: 0,
      inferredDays: 1,
      rows: [{ date: '2025-01-01', code: 'zz', source: 'trip country' }],
    });
    expect(odd).toContain('2025-01-01,zz,ZZ,trip country');
  });

  it('names the file after the dates it covers', () => {
    const d = daysPerCountry(sample().trips, ALL);
    expect(csvFilename(d, ALL)).toBe('aerly-days-per-country-2025-04-01-2025-04-09.csv');
    expect(
      csvFilename(
        { countries: [], unknownDays: 0, inferredDays: 0, rows: [] },
        { from: '2025-01-01', to: '2025-12-31' },
      ),
    ).toBe('aerly-days-per-country-2025-01-01-2025-12-31.csv');
    expect(csvFilename({ countries: [], unknownDays: 0, inferredDays: 0, rows: [] }, ALL)).toBe(
      'aerly-days-per-country-all.csv',
    );
  });
});

describe('parking', () => {
  // A week in a London airport car park whilst flying to Paris and back, on a
  // trip whose country is France. The car is parked the evening before the
  // flight out and collected the morning after the flight home.
  function parkedTrip() {
    return prepare(
      travelResponse(
        [
          travelPart({
            type: 'parking',
            start: '2025-05-01T20:00',
            end: '2025-05-09T09:00',
            from: LONDON,
          }),
          travelPart({
            start: '2025-05-02T08:00',
            end: '2025-05-02T10:00',
            from: LONDON,
            to: PARIS,
          }),
          travelPart({
            type: 'hotel',
            start: '2025-05-02T15:00',
            end: '2025-05-08T11:00',
            from: PARIS,
          }),
          travelPart({
            start: '2025-05-08T20:00',
            end: '2025-05-08T21:00',
            from: PARIS,
            to: LONDON,
          }),
        ],
        [{ id: 1, name: 'Test Trip', country_code: 'FR' }],
      ),
    );
  }

  it('never places you anywhere, nor stretches the trip', () => {
    const p = parkedTrip();
    expect(p.parts.map((tp) => tp.type)).not.toContain('parking');
    const days = daysPerCountry(p.trips, ALL);
    // Only the days the flights leave and land put you in the UK; without the
    // exclusion the car park would put all nine days there.
    expect(days.countries).toEqual([
      { code: 'fr', name: countryName('fr'), days: 7 },
      { code: 'gb', name: countryName('gb'), days: 2 },
    ]);
    expect(days.unknownDays).toBe(0);
    const h = headline(p.trips, ALL);
    expect(h.nights).toBe(6);
    expect(h.days).toBe(7);
    expect(h.cities).toBe(1);
    expect(h.countries).toBe(1);
  });

  it('does not fall back to the trip country for a parking-only trip', () => {
    const p = prepare(
      travelResponse(
        [
          travelPart({
            type: 'parking',
            start: '2025-06-01T08:00',
            end: '2025-06-03T08:00',
            from: null,
          }),
        ],
        [{ id: 1, name: 'Test Trip', country_code: 'FR' }],
      ),
    );
    expect(p.trips).toEqual([]);
    expect(daysPerCountry(p.trips, ALL).countries).toEqual([]);
  });
});
