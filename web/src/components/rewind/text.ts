import { DateTime } from 'luxon';

import { countryName } from '../../lib/travel/countries';
import { EARTH_CIRCUMFERENCE_MI, type Headline, type PlaceRow } from '../../lib/travel/figures';
import type { CardKind, Rewind } from '../../lib/travel/rewind';
import { formatDate, formatKm, formatMiles, plural } from '../travel/format';

/** The mean distance from the Earth to the Moon, in miles. */
const MOON_MI = 238855;

/** What each card is called, in its accessible name and its image's file name. */
export const CARD_NAMES: Record<CardKind, string> = {
  distance: 'Distance',
  compare: 'Year on year',
  cities: 'Top cities',
  map: 'Places visited',
  summary: 'Year summary',
  allTime: 'All time',
};

/** Laps of the Earth a distance comes to. */
export function earthLaps(miles: number): number {
  return miles / EARTH_CIRCUMFERENCE_MI;
}

function percent(share: number): string {
  if (share < 0.01) return 'under 1%';
  return `${Math.min(99, Math.round(share * 100))}%`;
}

function lapsText(miles: number): string {
  const laps = earthLaps(miles);
  return laps < 1
    ? `That's ${percent(laps)} of a lap of the Earth.`
    : `That's ${laps.toFixed(1)} laps of the Earth.`;
}

/** How far towards the Moon a distance reaches; 1 is all the way. */
export function moonShare(miles: number): number {
  return miles / MOON_MI;
}

function moonText(miles: number): string {
  const share = moonShare(miles);
  return share < 1
    ? `That's ${percent(share)} of the way to the Moon.`
    : `That's ${share.toFixed(1)} times the distance to the Moon.`;
}

function compareText(r: Rewind, previous: Headline): string {
  const diff = r.headline.days - previous.days;
  const before = r.partial ? `by this point in ${r.year - 1}` : `in ${r.year - 1}`;
  if (diff === 0) return `You were away for as many days as ${before}.`;
  const n = Math.abs(diff);
  return `You were away for ${plural(n, diff > 0 ? 'more day' : 'fewer day')} than ${before}.`;
}

/** "3 trips, 12 nights"; the nights only when any are recorded. */
export function cityDetail(c: PlaceRow): string {
  const trips = plural(c.trips, 'trip');
  return c.nights > 0 ? `${trips}, ${plural(c.nights, 'night')}` : trips;
}

/** The labels the two sides of the year-on-year card carry. */
export function compareLabels(r: Rewind): { now: string; before: string } {
  if (!r.partial) return { now: String(r.year), before: String(r.year - 1) };
  const through = DateTime.fromISO(r.through, { zone: 'utc' });
  // Taking a year off 29 February gives the 28th, as the comparison does.
  const label = (d: DateTime) => `${d.year} to ${d.toFormat('d LLL')}`;
  return { now: label(through), before: label(through.minus({ years: 1 })) };
}

function distance(miles: number): string {
  return `${formatMiles(miles)} (${formatKm(miles)})`;
}

function totals(h: Headline): string[] {
  return [
    plural(h.trips, 'trip'),
    plural(h.countries, 'country', 'countries'),
    plural(h.cities, 'city', 'cities'),
    `${plural(h.days, 'day')} away`,
  ];
}

export interface CardText {
  title: string;
  /** The rest of what the card says, for a screen reader. */
  lines: string[];
  /** The remark under the figures, where the card has one. */
  remark?: string;
}

/** A card in words. The title and remark are drawn on the card; the lines are
 * its figures, for anyone who cannot see the drawing. */
export function cardText(kind: CardKind, r: Rewind): CardText {
  const h = r.headline;
  const text = body(kind, r, h);
  if (r.partial && kind !== 'allTime') text.lines.push(throughText(r.through));
  return text;
}

/** "Counted up to 29 Dec 2026", on every card of a year still running. */
export function throughText(date: string): string {
  return `Counted up to ${formatDate(date)}`;
}

function body(kind: CardKind, r: Rewind, h: Headline): CardText {
  switch (kind) {
    case 'distance':
      return {
        title: `The distance you covered in ${r.year}`,
        lines: [distance(h.miles)],
        remark: lapsText(h.miles),
      };
    case 'compare': {
      const p = r.previous as Headline;
      const labels = compareLabels(r);
      const side = (label: string, x: Headline) =>
        `${label}: ${plural(x.trips, 'trip')}, ${plural(x.days, 'day')} away, ${distance(x.miles)}`;
      return {
        title: compareText(r, p),
        lines: [side(labels.now, h), side(labels.before, p)],
      };
    }
    case 'cities':
      return {
        title: `Your top cities in ${r.year}`,
        lines: r.topCities.map(
          (c, i) => `${i + 1}. ${c.name}, ${countryName(c.countryCode)}: ${cityDetail(c)}`,
        ),
      };
    case 'map':
      return {
        title: `Your map of ${r.year}`,
        lines: [
          `${plural(h.countries, 'country', 'countries')}, ${plural(h.cities, 'city', 'cities')}`,
          r.countries.map((c) => c.name).join(', '),
        ],
      };
    case 'summary':
      return {
        title: `${r.year} at a glance`,
        lines: [
          ...totals(h),
          `${plural(h.nights, 'night')} away`,
          distance(h.miles),
          ...(r.busiestMonth
            ? [`Busiest month: ${r.busiestMonth.name}, ${plural(r.busiestMonth.days, 'day')} away`]
            : []),
        ],
      };
    case 'allTime': {
      const all = r.allTime as NonNullable<Rewind['allTime']>;
      return {
        title: `All your travels since ${all.since}`,
        lines: [...totals(all.headline), distance(all.headline.miles), throughText(all.through)],
        remark: Math.round(all.headline.miles) > 0 ? moonText(all.headline.miles) : undefined,
      };
    }
  }
}
