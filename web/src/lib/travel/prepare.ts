import type { PlanPart, PlanType, TravelHistoryResponse } from '../../api/types';
import { dayKey } from '../time';
import { addDays, dateRange } from './dates';

/** Travel history counting rules. These are repeated in plain words on the
 * Help page, so a change here must change the help too.
 *
 * - Accommodation is a `hotel` part. Transport is a flight, train or ground
 *   part. The ways of getting around are those plus vehicle hire.
 * - A night is keyed by its evening date D: the night from D into D+1.
 * - Accommodation covers the nights from its check-in date up to the night
 *   before its check-out date; one without a check-out covers one night.
 * - Transport whose arrival date is after its departure date covers the nights
 *   from its departure date up to the night before it arrives, but no more
 *   nights than actually passed: a date skipped by crossing the date line
 *   eastwards is no night and no day of the trip.
 * - A trip runs from its first date to its last; its nights are the first date
 *   up to the night before the last. A trip night with neither accommodation
 *   nor overnight transport still counts, as "no accommodation recorded".
 * - Visits: a trip visits a city or country when it has a night or a plan
 *   there. Accommodation counts on each of its nights. Any other
 *   single-place part counts at its start, and at its end when that differs.
 *   Transport counts only where it arrives, and not then when the arrival is
 *   a connection (the trip's next transport leaves the same city within six
 *   hours with nothing else planned there in between) or is back where the
 *   trip's first journey left from (or, if that is unknown, where the last
 *   journey with a known end arrived).
 *
 * - Parking places you nowhere and is left out altogether: a week in an
 *   airport long-stay car park is the week you were away, not a week at home,
 *   and a car parked the night before a flight does not start the trip early.
 *
 * Every date is the local date at that end of the part, in its own zone. */

/** The ways of getting around, in display order. */
export const MODES = ['flight', 'train', 'ground', 'vehicle_hire'] as const;
export type Mode = (typeof MODES)[number];

const TRANSPORT: ReadonlySet<PlanType> = new Set<PlanType>(['flight', 'train', 'ground']);
const CONNECTION_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function isTransport(type: PlanType): boolean {
  return TRANSPORT.has(type);
}

export function isMode(type: PlanType): type is Mode {
  return (MODES as readonly string[]).includes(type);
}

/** Where one end of a part is: a city in a country, or just a country. */
export interface Place {
  /** "country|city", the city lower-cased; "country|" with no city. */
  key: string;
  city: string;
  /** Lowercase ISO 3166-1 alpha-2. */
  country: string;
  lat?: number;
  lon?: number;
}

export interface TravelPart {
  part: PlanPart;
  tripId: number;
  type: PlanType;
  /** Local date of the start, and of the end (the start's when there is none). */
  startDate: string;
  endDate: string;
  hasEnd: boolean;
  startMs: number;
  endMs: number;
  from: Place | null;
  to: Place | null;
}

/** A counted visit to a place on a date. */
export interface Visit {
  date: string;
  tripId: number;
  place: Place;
}

export interface PreparedTrip {
  id: number;
  name: string;
  /** The trip's lowercase ISO 3166-1 alpha-2 country; absent while it is
   * underived or unknown. */
  countryCode?: string;
  /** Included parts, in start order. */
  parts: TravelPart[];
  spanStart: string;
  spanEnd: string;
  visits: Visit[];
}

export interface Prepared {
  /** Trips with at least one included part, by start date. */
  trips: PreparedTrip[];
  tripById: Map<number, PreparedTrip>;
  /** Included parts across every trip, in start order. */
  parts: TravelPart[];
  /** Cancelled parts and cancelled flights, for the "not counted" footnote. */
  cancelled: { date: string; tripId: number }[];
}

function placeOf(city?: string, country?: string, lat?: number, lon?: number): Place | null {
  const cc = (country ?? '').toLowerCase();
  if (!cc) return null;
  const name = city ?? '';
  return { key: `${cc}|${name.toLowerCase()}`, city: name, country: cc, lat, lon };
}

// A trip's country code, lowercased; undefined while underived and for "zz",
// which the server stores when it could not work one out.
function tripCountry(code?: string): string | undefined {
  const cc = (code ?? '').toLowerCase();
  return /^[a-z]{2}$/.test(cc) && cc !== 'zz' ? cc : undefined;
}

function isCancelled(p: PlanPart): boolean {
  return p.status === 'cancelled' || p.flight?.flight_status === 'Cancelled';
}

function toTravelPart(p: PlanPart): TravelPart {
  const startDate = dayKey(p.start);
  const rawEnd = p.end ? dayKey(p.end) : startDate;
  const startMs = Date.parse(p.start.at);
  const endMs = p.end ? Date.parse(p.end.at) : startMs;
  const from = placeOf(p.start_city, p.start_country, p.start_lat, p.start_lon);
  return {
    part: p,
    tripId: p.trip_id ?? 0,
    type: p.type,
    startDate,
    endDate: rawEnd < startDate ? startDate : rawEnd,
    hasEnd: Boolean(p.end),
    startMs,
    endMs,
    from,
    // A stay or an excursion usually has only a start place, and ends where
    // it started; a journey with no end place has an unknown end.
    to:
      placeOf(p.end_city, p.end_country, p.end_lat, p.end_lon) ??
      (isTransport(p.type) ? null : from),
  };
}

/** The nights an accommodation part covers; none for anything else. */
export function accommodationNights(tp: TravelPart): string[] {
  if (tp.type !== 'hotel') return [];
  if (!tp.hasEnd) return [tp.startDate];
  return dateRange(tp.startDate, addDays(tp.endDate, -1));
}

// The dates from a transport part's departure up to the day before it
// arrives, split into the nights that passed on board and the dates skipped
// by crossing the date line eastwards. Local dates can run ahead of the
// clock: Los Angeles on Monday at 23:00 to Sydney on Wednesday at 07:00 spans
// two evening dates but only one night, and the Tuesday never happens.
function transportDates(tp: TravelPart): { nights: string[]; skipped: string[] } {
  if (!isTransport(tp.type)) return { nights: [], skipped: [] };
  const dates = dateRange(tp.startDate, addDays(tp.endDate, -1));
  const elapsed = Math.max(0, Math.ceil((tp.endMs - tp.startMs) / DAY_MS));
  return { nights: dates.slice(0, elapsed), skipped: dates.slice(elapsed) };
}

/** The nights an overnight transport part covers; none for anything else. */
export function transportNights(tp: TravelPart): string[] {
  return transportDates(tp).nights;
}

// The dates a trip's journeys skip by crossing the date line.
function skippedDates(trip: PreparedTrip): Set<string> {
  return new Set(trip.parts.flatMap((tp) => transportDates(tp).skipped));
}

/** Every night of a trip, whether or not anything covers it, less any date
 * skipped by crossing the date line. */
export function tripNights(trip: PreparedTrip): string[] {
  const skipped = skippedDates(trip);
  return dateRange(trip.spanStart, addDays(trip.spanEnd, -1)).filter((d) => !skipped.has(d));
}

/** Every date of a trip, less any skipped by crossing the date line. */
export function tripDays(trip: PreparedTrip): string[] {
  const skipped = skippedDates(trip);
  return dateRange(trip.spanStart, trip.spanEnd).filter((d) => !skipped.has(d));
}

// Whether a transport part's arrival is a connection: the trip's next
// transport leaves the same place within six hours, with nothing else planned
// there in between.
function isConnection(parts: TravelPart[], i: number, to: Place): boolean {
  const arrival = parts[i];
  for (let j = i + 1; j < parts.length; j++) {
    const next = parts[j];
    if (!isTransport(next.type)) {
      if (next.from?.key === to.key) return false;
      continue;
    }
    return next.from?.key === to.key && next.startMs - arrival.endMs <= CONNECTION_MS;
  }
  return false;
}

function tripVisits(parts: TravelPart[]): Visit[] {
  const out: Visit[] = [];
  // Home: where the first journey left from. When that is unknown (a taxi to
  // the airport with no pickup address), where the last journey with a known
  // end arrived, so the trip home is not counted as a visit; the airport city
  // would not do. A one-way trip loses its final arrival this way, though
  // nights stayed there still count.
  const journeys = parts.filter((tp) => isTransport(tp.type));
  let lastEnd: string | undefined;
  if (journeys.length > 1) {
    for (const tp of journeys) if (tp.to) lastEnd = tp.to.key;
  }
  const origin = journeys[0]?.from?.key ?? lastEnd;
  parts.forEach((tp, i) => {
    const add = (date: string, place: Place | null) => {
      if (place) out.push({ date, tripId: tp.tripId, place });
    };
    if (tp.type === 'hotel') {
      for (const d of accommodationNights(tp)) add(d, tp.from);
      if (tp.to && tp.to.key !== tp.from?.key) add(tp.endDate, tp.to);
      return;
    }
    if (!isTransport(tp.type)) {
      add(tp.startDate, tp.from);
      if (tp.to && tp.to.key !== tp.from?.key) add(tp.endDate, tp.to);
      return;
    }
    if (!tp.to || tp.to.key === origin || isConnection(parts, i, tp.to)) return;
    add(tp.endDate, tp.to);
  });
  return out;
}

/** Sort the payload into included parts and trips, ready for the figures. */
export function prepare(resp: TravelHistoryResponse): Prepared {
  const names = new Map(resp.trips.map((t) => [t.id, t]));
  const cancelled: Prepared['cancelled'] = [];
  const parts: TravelPart[] = [];
  for (const p of resp.parts) {
    if (p.dismissed_at || p.type === 'parking') continue;
    const tp = toTravelPart(p);
    if (isCancelled(p)) {
      cancelled.push({ date: tp.startDate, tripId: tp.tripId });
      continue;
    }
    parts.push(tp);
  }
  parts.sort((a, b) => a.startMs - b.startMs || a.part.id - b.part.id);

  const grouped = new Map<number, TravelPart[]>();
  for (const tp of parts) {
    const list = grouped.get(tp.tripId) ?? [];
    list.push(tp);
    grouped.set(tp.tripId, list);
  }
  const trips: PreparedTrip[] = [];
  for (const [id, list] of grouped) {
    const meta = names.get(id);
    trips.push({
      id,
      name: meta?.name || 'Untitled trip',
      countryCode: tripCountry(meta?.country_code),
      parts: list,
      spanStart: list[0].startDate,
      spanEnd: list.reduce((m, tp) => (tp.endDate > m ? tp.endDate : m), list[0].endDate),
      visits: tripVisits(list),
    });
  }
  trips.sort((a, b) =>
    a.spanStart < b.spanStart ? -1 : a.spanStart > b.spanStart ? 1 : a.id - b.id,
  );
  return { trips, tripById: new Map(trips.map((t) => [t.id, t])), parts, cancelled };
}
