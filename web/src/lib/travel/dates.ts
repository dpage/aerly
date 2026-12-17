import { DateTime } from 'luxon';

/** Calendar dates in the travel history are "YYYY-MM-DD" strings, so string
 * order is date order. These helpers do the arithmetic in UTC, where every day
 * is 24 hours long, so a daylight saving change never skips or repeats one. */

function parse(d: string): DateTime {
  return DateTime.fromISO(d, { zone: 'utc' });
}

/** The date n days after d (before it when n is negative). */
export function addDays(d: string, n: number): string {
  return parse(d).plus({ days: n }).toISODate() as string;
}

/** Every date from `from` to `to` inclusive; empty when `to` is before `from`. */
export function dateRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Whole days from `a` to `b`: positive when b is later. */
export function daysBetween(a: string, b: string): number {
  return Math.round(parse(b).diff(parse(a), 'days').days);
}

/** Today's date in a time zone. */
export function todayIn(zone: string, now: Date = new Date()): string {
  return DateTime.fromJSDate(now).setZone(zone).toISODate() as string;
}

/** The calendar year of a date. */
export function yearOf(d: string): number {
  return Number(d.slice(0, 4));
}

/** The first and last date of a calendar year. */
export function yearRange(year: number): { from: string; to: string } {
  const y = String(year).padStart(4, '0');
  return { from: `${y}-01-01`, to: `${y}-12-31` };
}
