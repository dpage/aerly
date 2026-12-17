import { countryName } from './countries';
import { addDays, dateRange } from './dates';
import { inRange, type DateRange } from './period';
import { isTransport, tripDays, type PreparedTrip, type TravelPart } from './prepare';

/** Days per country, for residence and visa questions.
 *
 * Each part puts you in its start country on its start date and in its end
 * country on its end date. A part that stays in one place and has an end
 * (accommodation, vehicle hire, a multi-day event) also covers every date in
 * between, in its start country; transport does not cover the dates it spans.
 * A day can count in two countries.
 *
 * A day no plan places you on can still be inferred, by the first of these
 * that applies:
 *
 * - Between journeys: a journey arrives in a country and the trip's next
 *   journey leaves from that same country, so the dates in between count
 *   there. When the next journey leaves from another country, or either end is
 *   unknown, the dates in between are left alone. Another trip recorded inside
 *   that gap splits it: its own days come from it, and each remaining stretch
 *   counts only when the journeys either side of it, whichever trip they
 *   belong to, arrive in and leave from the same country.
 * - Trip country: a part with neither a start nor an end country covers its
 *   dates (as above) in the trip's country, when the trip has one.
 *
 * Inferred days count like any other, and are marked as inferred. A date
 * inside a trip with nothing placing you anywhere, even then, is "no location
 * recorded". */

/** Where a day's countries came from: a plan's own place, or inferred. */
export type PresenceSource = 'plan' | 'between journeys' | 'trip country';

/** The countries a date puts you in, and the source they came from. */
export interface DayPresence {
  source: PresenceSource;
  countries: Set<string>;
}

// The dates a part covers: its start and end, and for anything but transport
// every date in between.
function partDates(tp: TravelPart): { start: string; middle: string[]; end: string } {
  const middle = isTransport(tp.type)
    ? []
    : dateRange(addDays(tp.startDate, 1), addDays(tp.endDate, -1));
  return { start: tp.startDate, middle, end: tp.endDate };
}

// The stretches of the gap between a trip's journey and its next one that the
// trip itself can infer. Another trip's journeys starting or ending inside the
// gap cut it, and the stretches between two of that other trip's journeys are
// left to that trip, so a trip recorded inside another's gap is not counted
// twice. Each stretch is the journey that arrives and the one that leaves.
function gapSegments(
  arrival: TravelPart,
  departure: TravelPart,
  allJourneys: TravelPart[],
): [TravelPart, TravelPart][] {
  const inside = (ms: number) => ms > arrival.endMs && ms < departure.startMs;
  const bounds = [
    arrival,
    ...allJourneys.filter(
      (j) => j.tripId !== arrival.tripId && (inside(j.startMs) || inside(j.endMs)),
    ),
    departure,
  ];
  const out: [TravelPart, TravelPart][] = [];
  for (let i = 0; i + 1 < bounds.length; i++) {
    const [x, y] = [bounds[i], bounds[i + 1]];
    if (x.tripId === y.tripId && x.tripId !== arrival.tripId) continue;
    out.push([x, y]);
  }
  return out;
}

/** Every date with plans, or inferred from them, and the countries it puts
 * you in. Each date takes its countries from one source only: a plan's place
 * first, then the dates between journeys, then the trip's country. */
export function presenceByDate(trips: PreparedTrip[]): Map<string, DayPresence> {
  const layers: Record<PresenceSource, Map<string, Set<string>>> = {
    plan: new Map(),
    'between journeys': new Map(),
    'trip country': new Map(),
  };
  const put = (source: PresenceSource, date: string, country: string | undefined) => {
    if (!country) return;
    const layer = layers[source];
    const set = layer.get(date) ?? new Set<string>();
    set.add(country);
    layer.set(date, set);
  };
  const allJourneys = trips
    .flatMap((t) => t.parts.filter((tp) => isTransport(tp.type)))
    .sort((a, b) => a.startMs - b.startMs || a.part.id - b.part.id);
  for (const t of trips) {
    for (const tp of t.parts) {
      const { start, middle, end } = partDates(tp);
      if (!tp.from && !tp.to) {
        for (const d of [start, ...middle, end]) put('trip country', d, t.countryCode);
        continue;
      }
      put('plan', start, tp.from?.country);
      for (const d of middle) put('plan', d, tp.from?.country);
      put('plan', end, tp.to?.country);
    }
    const journeys = t.parts.filter((tp) => isTransport(tp.type));
    for (let i = 0; i + 1 < journeys.length; i++) {
      for (const [x, y] of gapSegments(journeys[i], journeys[i + 1], allJourneys)) {
        const arrived = x.to?.country;
        if (!arrived || y.from?.country !== arrived) continue;
        for (const d of dateRange(addDays(x.endDate, 1), addDays(y.startDate, -1))) {
          put('between journeys', d, arrived);
        }
      }
    }
  }
  const out = new Map<string, DayPresence>();
  for (const source of ['plan', 'between journeys', 'trip country'] as const) {
    for (const [date, countries] of layers[source]) {
      if (!out.has(date)) out.set(date, { source, countries });
    }
  }
  return out;
}

export interface DaysPerCountry {
  countries: { code: string; name: string; days: number }[];
  /** Trip dates with nothing placing you in any country. */
  unknownDays: number;
  /** Dates placed only by inference: between journeys or the trip's country. */
  inferredDays: number;
  /** One row per country per date, by date; code and source null for no
   * location. */
  rows: (
    | { date: string; code: string; source: PresenceSource }
    | { date: string; code: null; source: null }
  )[];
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
  let inferredDays = 0;
  for (const date of [...dates].sort()) {
    const day = presence.get(date);
    if (!day) {
      unknownDays += 1;
      rows.push({ date, code: null, source: null });
      continue;
    }
    if (day.source !== 'plan') inferredDays += 1;
    for (const code of [...day.countries].sort()) {
      counts.set(code, (counts.get(code) ?? 0) + 1);
      rows.push({ date, code, source: day.source });
    }
  }
  return {
    countries: [...counts]
      .map(([code, days]) => ({ code, name: countryName(code), days }))
      .sort((a, b) => b.days - a.days || a.name.localeCompare(b.name)),
    unknownDays,
    inferredDays,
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

/** The dates spent in a Schengen member, counting each date once, inferred
 * dates included, as in the days per country. */
export function schengenDays(presence: Map<string, DayPresence>): Set<string> {
  const out = new Set<string>();
  for (const [date, day] of presence) {
    if ([...day.countries].some((c) => inSchengen(c, date))) out.add(date);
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
  /** Of asAt's count, the days placed in a member state only by inference. */
  inferredDays: number;
}

/** The Schengen 90/180 count: for a date R, the number of distinct dates from
 * R-179 to R spent in a member state. Reported as at the range's end, with the
 * highest count for any date in the range. An open end of the range takes the
 * first or last date with plans. Inferred days count, as in the days per
 * country. Also counts, in that last window, the trip dates with no location
 * recorded and the Schengen days that were inferred. Null when there are no
 * plans at all. */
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
  let inferred = 0;
  for (const d of days) {
    if (d >= windowStart && d <= to && presence.get(d)?.source !== 'plan') inferred += 1;
  }
  return {
    asAt,
    peak,
    over: asAt.count > LIMIT || peak.count > LIMIT,
    unknownDays: unknown.size,
    inferredDays: inferred,
  };
}

const RULE =
  'Each day counts in every country your plans put you in that day: the start and ' +
  'end of each plan, and every day of a stay. A day can count in two countries. ' +
  'A day with no place is inferred where it can be: between a journey arriving in a ' +
  "country and the next journey leaving from that same country, or from the trip's " +
  'country for a plan with no place. The source column says which.';
const CAVEAT = 'This is not legal or tax advice: a missing or wrong plan makes the count wrong.';

function field(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** The days per country as CSV (RFC 4180): the counting rule and the caveat
 * first, then a date,country_code,country,source row per country per day. */
export function toCSV(d: DaysPerCountry): string {
  const lines = [
    field(RULE),
    field(CAVEAT),
    'date,country_code,country,source',
    ...d.rows.map((r) =>
      r.code === null
        ? `${r.date},,no location recorded,`
        : [r.date, r.code, countryName(r.code), r.source].map(field).join(','),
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
