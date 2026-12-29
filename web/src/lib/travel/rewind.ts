import { Info } from 'luxon';

import { yearRange } from './dates';
import {
  buildReport,
  daySet,
  yearByYear,
  type Headline,
  type MapData,
  type PlaceRow,
} from './figures';
import type { DateRange } from './period';
import type { Prepared, PreparedTrip } from './prepare';

/** Aerly Rewind: one calendar year of the travel history as a set of cards.
 * Every figure comes from the travel history's own report for that year in its
 * past view, so the two never disagree. That also settles a year that is not
 * over: dates up to today count, later ones do not, and the year before is
 * compared over the same dates. */

const TOP_CITIES = 5;

export interface Rewind {
  year: number;
  /** The last date counted: 31 December, or today while the year is running. */
  through: string;
  /** Whether the year still has days to come. */
  partial: boolean;
  headline: Headline;
  /** The year before, over the same dates; null when it had no trips. */
  previous: Headline | null;
  /** The most-visited cities, in the order travel history lists them. */
  topCities: PlaceRow[];
  countries: PlaceRow[];
  map: MapData;
  busiestMonth: { name: string; days: number } | null;
  /** Everything up to today; null when all of it was in this year. */
  allTime: { since: number; through: string; headline: Headline } | null;
}

/** The years with any travel up to today, newest first. */
export function rewindYears(prep: Prepared, today: string): number[] {
  return yearByYear(prep.trips, 'past', today)
    .filter((y) => y.trips > 0)
    .map((y) => y.year)
    .reverse();
}

const MONTHS = Info.months('long', { locale: 'en-GB' });

/** The month with the most days away, the earlier one when two tie. */
export function busiestMonth(trips: PreparedTrip[], range: DateRange): Rewind['busiestMonth'] {
  const days = new Array<number>(12).fill(0);
  for (const d of daySet(trips, range)) days[Number(d.slice(5, 7)) - 1] += 1;
  const most = Math.max(...days);
  return most > 0 ? { name: MONTHS[days.indexOf(most)], days: most } : null;
}

/** The Rewind for a year; null when it has no trips up to today. */
export function buildRewind(prep: Prepared, year: number, today: string): Rewind | null {
  const report = buildReport(prep, { period: yearRange(year), when: 'past', search: '' }, today);
  if (report.trips.length === 0) return null;
  const all = buildReport(prep, { period: 'all', when: 'past', search: '' }, today);
  const yearEnd = yearRange(year).to;
  const partial = today < yearEnd;
  return {
    year,
    through: partial ? today : yearEnd,
    partial,
    headline: report.headline,
    previous:
      report.previous && report.previous.headline.trips > 0 ? report.previous.headline : null,
    topCities: report.places.cities.slice(0, TOP_CITIES),
    countries: report.places.countries,
    map: report.map,
    busiestMonth: busiestMonth(report.trips, report.range),
    allTime:
      all.years.length > 1
        ? { since: all.years[0].year, through: today, headline: all.headline }
        : null,
  };
}

export type CardKind = 'distance' | 'compare' | 'cities' | 'map' | 'summary' | 'allTime';

/** The cards a Rewind has something to show on, in order. */
export function rewindCards(r: Rewind, hideMaps: boolean): CardKind[] {
  const has: [CardKind, boolean][] = [
    ['distance', Math.round(r.headline.miles) > 0],
    ['compare', r.previous !== null],
    ['cities', r.topCities.length > 0],
    ['map', !hideMaps && r.countries.length > 0],
    ['summary', true],
    ['allTime', r.allTime !== null],
  ];
  return has.filter(([, show]) => show).map(([kind]) => kind);
}
