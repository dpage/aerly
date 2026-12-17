import { countryName } from './countries';
import { addDays, dateRange } from './dates';
import { inRange, type DateRange } from './period';
import { isTransport, tripDays, type PreparedTrip } from './prepare';

/** Days per country, for residence and visa questions.
 *
 * Each part puts you in its start country on its start date and in its end
 * country on its end date. A part that stays in one place and has an end
 * (accommodation, vehicle hire, a multi-day event) also covers every date in
 * between, in its start country; transport does not cover the dates it spans.
 * A day can count in two countries. A date inside a trip with nothing placing
 * you anywhere is "no location recorded". */

/** Every date with plans, and the countries they put you in that day. */
export function presenceByDate(trips: PreparedTrip[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const put = (date: string, country: string | undefined) => {
    if (!country) return;
    const set = out.get(date) ?? new Set<string>();
    set.add(country);
    out.set(date, set);
  };
  for (const t of trips) {
    for (const tp of t.parts) {
      const start = tp.from?.country;
      put(tp.startDate, start);
      if (!isTransport(tp.type)) {
        for (const d of dateRange(addDays(tp.startDate, 1), addDays(tp.endDate, -1))) put(d, start);
      }
      put(tp.endDate, tp.to?.country);
    }
  }
  return out;
}

export interface DaysPerCountry {
  countries: { code: string; name: string; days: number }[];
  /** Trip dates with nothing placing you in any country. */
  unknownDays: number;
  /** One row per country per date, by date; code null for no location. */
  rows: { date: string; code: string | null }[];
}

/** Days in each country across the trips' dates inside the range. */
export function daysPerCountry(trips: PreparedTrip[], range: DateRange): DaysPerCountry {
  const presence = presenceByDate(trips);
  const dates = new Set<string>();
  for (const t of trips) {
    for (const d of tripDays(t)) if (inRange(d, range)) dates.add(d);
  }
  const counts = new Map<string, number>();
  const rows: DaysPerCountry['rows'] = [];
  let unknownDays = 0;
  for (const date of [...dates].sort()) {
    const here = [...(presence.get(date) ?? [])].sort();
    if (here.length === 0) {
      unknownDays += 1;
      rows.push({ date, code: null });
    }
    for (const code of here) {
      counts.set(code, (counts.get(code) ?? 0) + 1);
      rows.push({ date, code });
    }
  }
  return {
    countries: [...counts]
      .map(([code, days]) => ({ code, name: countryName(code), days }))
      .sort((a, b) => b.days - a.days || a.name.localeCompare(b.name)),
    unknownDays,
    rows,
  };
}

/** Schengen area members and the date each joined (null: before any date the
 * history is likely to hold). Checked 17 December 2026 against the European
 * Commission's list: Croatia joined on 1 January 2023, Bulgaria and Romania on
 * 31 March 2024. Cyprus is not a member yet (accession is targeted for 2027),
 * nor is Ireland. Add a member here, with its date, when it joins. */
export const SCHENGEN: Readonly<Record<string, string | null>> = {
  at: null,
  be: null,
  bg: '2024-03-31',
  ch: null,
  cz: null,
  de: null,
  dk: null,
  ee: null,
  es: null,
  fi: null,
  fr: null,
  gr: null,
  hr: '2023-01-01',
  hu: null,
  is: null,
  it: null,
  li: null,
  lt: null,
  lu: null,
  lv: null,
  mt: null,
  nl: null,
  no: null,
  pl: null,
  pt: null,
  ro: '2024-03-31',
  se: null,
  si: null,
  sk: null,
};

/** Whether a country was in the Schengen area on a date. */
export function inSchengen(code: string, date: string): boolean {
  if (!(code in SCHENGEN)) return false;
  const joined = SCHENGEN[code];
  return joined === null || date >= joined;
}

/** The dates spent in a Schengen member, counting each date once. */
export function schengenDays(presence: Map<string, Set<string>>): Set<string> {
  const out = new Set<string>();
  for (const [date, codes] of presence) {
    if ([...codes].some((c) => inSchengen(c, date))) out.add(date);
  }
  return out;
}

const WINDOW = 180;
const LIMIT = 90;

export interface SchengenCheck {
  /** The count of Schengen days in the 180 days up to the range's end. */
  asAt: { date: string; count: number };
  /** The highest count for any date in the range, at its first date. */
  peak: { date: string; count: number };
  /** True when either is over 90. */
  over: boolean;
  /** Trip dates in the 180 days to asAt with nothing placing you anywhere:
   * the count leaves them out, so it may read low. */
  unknownDays: number;
}

/** The Schengen 90/180 count: for a date R, the number of distinct dates from
 * R-179 to R spent in a member state. Reported as at the range's end, with the
 * highest count for any date in the range. An open end of the range takes the
 * first or last date with plans. Also counts the trip dates in that last
 * window with no location recorded. Null when there are no plans at all. */
export function schengenCheck(trips: PreparedTrip[], range: DateRange): SchengenCheck | null {
  const presence = presenceByDate(trips);
  if (presence.size === 0) return null;
  const known = [...presence.keys()].sort();
  const from = range.from ?? known[0];
  const to = range.to ?? known[known.length - 1];
  const days = schengenDays(presence);
  // A sliding window: add R, drop R-180.
  let count = 0;
  for (const d of dateRange(addDays(from, -WINDOW), addDays(from, -1))) {
    if (days.has(d)) count += 1;
  }
  let peak = { date: from, count: 0 };
  for (const r of dateRange(from, to)) {
    if (days.has(r)) count += 1;
    if (days.has(addDays(r, -WINDOW))) count -= 1;
    if (count > peak.count) peak = { date: r, count };
  }
  const asAt = { date: to, count };
  const windowStart = addDays(to, -(WINDOW - 1));
  const unknown = new Set<string>();
  for (const t of trips) {
    for (const d of tripDays(t)) {
      if (d >= windowStart && d <= to && !presence.has(d)) unknown.add(d);
    }
  }
  return {
    asAt,
    peak,
    over: asAt.count > LIMIT || peak.count > LIMIT,
    unknownDays: unknown.size,
  };
}

const RULE =
  'Each day counts in every country your plans put you in that day: the start and ' +
  'end of each plan, and every day of a stay. A day can count in two countries.';
const CAVEAT = 'This is not legal or tax advice: a missing or wrong plan makes the count wrong.';

function field(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** The days per country as CSV (RFC 4180): the counting rule and the caveat
 * first, then a date,country_code,country row per country per day. */
export function toCSV(d: DaysPerCountry): string {
  const lines = [
    field(RULE),
    field(CAVEAT),
    'date,country_code,country',
    ...d.rows.map((r) =>
      r.code === null
        ? `${r.date},,no location recorded`
        : [r.date, r.code, countryName(r.code)].map(field).join(','),
    ),
  ];
  return lines.join('\r\n') + '\r\n';
}

/** "aerly-days-per-country-<from>-<to>.csv", from the range or, where it is
 * open, the dates the rows cover. */
export function csvFilename(d: DaysPerCountry, range: DateRange): string {
  const from = range.from ?? d.rows[0]?.date;
  const to = range.to ?? d.rows[d.rows.length - 1]?.date;
  return from && to ? `aerly-days-per-country-${from}-${to}.csv` : 'aerly-days-per-country-all.csv';
}
