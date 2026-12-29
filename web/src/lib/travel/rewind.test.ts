import { describe, expect, it } from 'vitest';

import { PARIS, travelPart, travelResponse } from '../../test/travel-fixtures';
import { rewindSample } from '../../test/rewind-fixtures';
import { yearRange } from './dates';
import { buildReport } from './figures';
import { prepare } from './prepare';
import { buildRewind, rewindCards, rewindYears, type Rewind } from './rewind';
import { promptYear } from './rewind-prompt';

const TODAY = '2026-12-17';
const prep = prepare(rewindSample());
const build = (year: number, today = TODAY) => buildRewind(prep, year, today) as Rewind;

describe('buildRewind', () => {
  it.each([
    [2024, TODAY],
    [2025, TODAY],
    [2026, TODAY],
    [2026, '2027-01-02'],
  ])('shows the figures travel history shows for %i on %s', (year, today) => {
    const report = buildReport(prep, { period: yearRange(year), when: 'past', search: '' }, today);
    const r = build(year, today);
    expect(r.headline).toEqual(report.headline);
    expect(r.countries).toEqual(report.places.countries);
    expect(r.map).toEqual(report.map);
  });

  it('counts a year in progress up to today, against the same dates a year before', () => {
    const r = build(2026);
    expect(r).toMatchObject({ partial: true, through: TODAY });
    // New York (8 days) and the first 3 days of Lyon; not the Paris trip to come.
    expect(r.headline).toMatchObject({ trips: 2, days: 11 });
    // Rome alone: Dubai was after 17 December 2025.
    expect(r.previous).toMatchObject({ trips: 1, days: 4 });
    expect(r.topCities.map((c) => c.name)).not.toContain('Paris');
  });

  it('counts the whole of a finished year, against the whole year before', () => {
    const r = build(2026, '2027-01-02');
    expect(r).toMatchObject({ partial: false, through: '2026-12-31' });
    expect(r.headline.trips).toBe(3);
    expect(r.previous?.trips).toBe(2);
  });

  it('treats 31 December as the end of the year', () => {
    expect(build(2026, '2026-12-31').partial).toBe(false);
    expect(build(2026, '2026-12-30').partial).toBe(true);
  });

  it('gives all-time totals up to today', () => {
    expect(build(2025).allTime).toMatchObject({ since: 2024, through: TODAY });
    expect(build(2025).allTime?.headline.trips).toBe(5);
  });

  it('finds the busiest month, the earlier of two that tie', () => {
    expect(build(2026).busiestMonth).toEqual({ name: 'May', days: 8 });
    const tied = prepare(
      travelResponse([
        travelPart({ trip: 1, start: '2026-02-03T08:00', end: '2026-02-03T10:00', to: PARIS }),
        travelPart({ trip: 2, start: '2026-04-03T08:00', end: '2026-04-03T10:00', to: PARIS }),
      ]),
    );
    expect(buildRewind(tied, 2026, TODAY)?.busiestMonth).toEqual({ name: 'February', days: 1 });
  });

  it('has nothing for a year without trips, or one still to come', () => {
    expect(buildRewind(prep, 2023, TODAY)).toBeNull();
    expect(buildRewind(prep, 2027, TODAY)).toBeNull();
  });
});

describe('rewindYears', () => {
  it('lists the years travelled in up to today, newest first', () => {
    expect(rewindYears(prep, TODAY)).toEqual([2026, 2025, 2024]);
    expect(rewindYears(prep, '2025-06-01')).toEqual([2025, 2024]);
  });
});

describe('rewindCards', () => {
  it('shows every card when there is something on each', () => {
    expect(rewindCards(build(2026), false)).toEqual([
      'distance',
      'compare',
      'cities',
      'map',
      'summary',
      'allTime',
    ]);
  });

  it('leaves the map out when maps are hidden', () => {
    expect(rewindCards(build(2026), true)).not.toContain('map');
  });

  it('leaves out cards with nothing to show', () => {
    const only = prepare(
      travelResponse([
        travelPart({ type: 'dining', start: '2026-02-03T19:00', from: null, to: null }),
      ]),
    );
    expect(rewindCards(buildRewind(only, 2026, TODAY) as Rewind, false)).toEqual(['summary']);
  });
});

describe('promptYear', () => {
  it.each([
    ['2026-12-25', null],
    ['2026-12-26', 2026],
    ['2026-12-31', 2026],
    ['2027-01-01', 2026],
    ['2027-01-31', 2026],
    ['2027-02-01', null],
  ])('on %s offers %s', (today, year) => {
    expect(promptYear(today)).toBe(year);
  });
});
