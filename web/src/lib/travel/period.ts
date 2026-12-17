import { addDays, daysBetween, yearOf, yearRange } from './dates';
import { DateTime } from 'luxon';

/** The periods the travel history can show. `last12` is the twelve months up
 * to today in the past view, and the twelve months from tomorrow in the
 * upcoming view. */
export type PeriodKey = 'thisYear' | 'lastYear' | 'last12' | 'all';
export type Period = PeriodKey | { from: string; to: string };
export type When = 'past' | 'upcoming';

/** An inclusive range of "YYYY-MM-DD" dates; null is open-ended. */
export interface DateRange {
  from: string | null;
  to: string | null;
}

function shiftYears(d: string, n: number): string {
  return DateTime.fromISO(d, { zone: 'utc' }).plus({ years: n }).toISODate() as string;
}

function rawRange(period: Period, when: When, today: string): DateRange {
  const year = yearOf(today);
  switch (period) {
    case 'thisYear':
      return yearRange(year);
    case 'lastYear':
      return yearRange(year - 1);
    case 'last12':
      return when === 'past'
        ? { from: addDays(shiftYears(today, -1), 1), to: today }
        : { from: addDays(today, 1), to: shiftYears(today, 1) };
    case 'all':
      return { from: null, to: null };
    default:
      return period.from <= period.to
        ? { from: period.from, to: period.to }
        : { from: period.to, to: period.from };
  }
}

/** Narrow `a` to the part that is also inside `b`. */
export function clampRange(a: DateRange, b: DateRange): DateRange {
  const from = a.from === null ? b.from : b.from === null || a.from > b.from ? a.from : b.from;
  const to = a.to === null ? b.to : b.to === null || a.to < b.to ? a.to : b.to;
  return { from, to };
}

/** The range a "past" or "upcoming" view allows: up to today, or from tomorrow. */
export function whenRange(when: When, today: string): DateRange {
  return when === 'past' ? { from: null, to: today } : { from: addDays(today, 1), to: null };
}

/** A period's dates, clamped to the past (ending today) or the upcoming
 * (starting tomorrow) view. Today is the viewer's local date. */
export function periodRange(period: Period, when: When, today: string): DateRange {
  return clampRange(rawRange(period, when, today), whenRange(when, today));
}

export function inRange(d: string, r: DateRange): boolean {
  return (r.from === null || d >= r.from) && (r.to === null || d <= r.to);
}

/** Whether the dates from `a` to `b` share any date with the range. */
export function overlaps(a: string, b: string, r: DateRange): boolean {
  if (isEmptyRange(r)) return false;
  return (r.from === null || b >= r.from) && (r.to === null || a <= r.to);
}

export function isEmptyRange(r: DateRange): boolean {
  return r.from !== null && r.to !== null && r.from > r.to;
}

/** The year a custom period covers, when it is exactly one calendar year (as
 * clicking a bar on the year-by-year chart sets). */
export function periodYear(period: Period): number | null {
  if (typeof period === 'string') return null;
  const year = yearOf(period.from);
  const r = yearRange(year);
  return period.from === r.from && period.to === r.to ? year : null;
}

// The calendar year a period covers, if it covers exactly one.
function calendarYear(period: Period, today: string): number | null {
  if (period === 'thisYear') return yearOf(today);
  if (period === 'lastYear') return yearOf(today) - 1;
  return periodYear(period);
}

/** The period a clamped range is compared with: for a calendar year, the same
 * dates a year earlier (so "this year so far" is compared with the same part
 * of last year); otherwise the same number of days immediately before. None
 * for all time, an open-ended or an empty range. */
export function previousRange(period: Period, clamped: DateRange, today: string): DateRange | null {
  if (period === 'all' || clamped.from === null || clamped.to === null) return null;
  if (isEmptyRange(clamped)) return null;
  if (calendarYear(period, today) !== null) {
    return { from: shiftYears(clamped.from, -1), to: shiftYears(clamped.to, -1) };
  }
  const days = daysBetween(clamped.from, clamped.to) + 1;
  return { from: addDays(clamped.from, -days), to: addDays(clamped.from, -1) };
}

/** What a change is measured against: "on 2025", "on the previous 12 months"
 * or "on the previous period"; null when there is nothing to compare. */
export function deltaLabel(period: Period, today: string): string | null {
  if (period === 'all') return null;
  const year = calendarYear(period, today);
  if (year !== null) return `on ${year - 1}`;
  if (period === 'last12') return 'on the previous 12 months';
  return 'on the previous period';
}
