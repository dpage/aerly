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

// London to Paris by train, three nights there, a day trip to nowhere
// recorded, then an overnight flight from Paris to New York and home.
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
      travelPart({ start: '2025-04-06T22:00', end: '2025-04-07T01:00', from: PARIS, to: NEW_YORK }),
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
    const at = (d: string) => [...(p.get(d) ?? [])].sort();
    expect(at('2025-04-01')).toEqual(['fr', 'gb']);
    expect(at('2025-04-02')).toEqual(['fr']);
    expect(at('2025-04-04')).toEqual(['fr']);
    // Nothing recorded on the 5th; the flight's middle dates are not covered.
    expect(at('2025-04-05')).toEqual([]);
    expect(at('2025-04-06')).toEqual(['fr']);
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
      expect([...(p.get(d) ?? [])]).toEqual(['fr']);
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
    expect([...(p2.get('2025-04-04') ?? [])]).toEqual(['it']);
  });
});

describe('daysPerCountry', () => {
  it('counts days per country and the days with no location', () => {
    const d = daysPerCountry(sample().trips, ALL);
    expect(d.countries).toEqual([
      { code: 'fr', name: 'France', days: 5 },
      { code: 'gb', name: 'United Kingdom', days: 2 },
      { code: 'us', name: 'United States', days: 2 },
    ]);
    expect(d.unknownDays).toBe(1);
    expect(d.rows.slice(0, 3)).toEqual([
      { date: '2025-04-01', code: 'fr' },
      { date: '2025-04-01', code: 'gb' },
      { date: '2025-04-02', code: 'fr' },
    ]);
    expect(d.rows).toContainEqual({ date: '2025-04-05', code: null });
  });

  it('keeps to the range', () => {
    const d = daysPerCountry(sample().trips, { from: '2025-04-05', to: '2025-04-06' });
    expect(d.countries).toEqual([{ code: 'fr', name: 'France', days: 1 }]);
    expect(d.unknownDays).toBe(1);
    expect(d.rows).toHaveLength(2);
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
    expect(check?.asAt).toEqual({ date: '2025-04-09', count: 5 });
    expect(check?.peak).toEqual({ date: '2025-04-06', count: 5 });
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
      'date,country_code,country',
      '2025-04-04,fr,France',
      '2025-04-05,,no location recorded',
      '',
    ]);
  });

  it('quotes fields that need it', () => {
    const csv = toCSV({
      countries: [],
      unknownDays: 0,
      rows: [{ date: '2025-01-01', code: 'xk' }],
    });
    expect(csv).toContain('2025-01-01,xk,Kosovo');
    const odd = toCSV({
      countries: [],
      unknownDays: 0,
      rows: [{ date: '2025-01-01', code: 'zz' }],
    });
    expect(odd).toContain('2025-01-01,zz,ZZ');
  });

  it('names the file after the dates it covers', () => {
    const d = daysPerCountry(sample().trips, ALL);
    expect(csvFilename(d, ALL)).toBe('aerly-days-per-country-2025-04-01-2025-04-09.csv');
    expect(
      csvFilename(
        { countries: [], unknownDays: 0, rows: [] },
        { from: '2025-01-01', to: '2025-12-31' },
      ),
    ).toBe('aerly-days-per-country-2025-01-01-2025-12-31.csv');
    expect(csvFilename({ countries: [], unknownDays: 0, rows: [] }, ALL)).toBe(
      'aerly-days-per-country-all.csv',
    );
  });
});
