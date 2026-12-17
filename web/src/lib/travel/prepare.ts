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
 *   from its departure date up to the night before it arrives.
 * - A trip runs from its first date to its last; its nights are the first date
 *   up to the night before the last. A trip night with neither accommodation
 *   nor overnight transport still counts, as "no accommodation recorded".
 * - Visits: a trip visits a city or country when it has a night or a plan
 *   there. A single-place part (anything but transport) counts at its start,
 *   and at its end when that differs. Transport counts only where it arrives,
 *   and not then when the arrival is a connection (the trip's next transport
 *   leaves the same city within six hours with nothing else planned there in
 *   between) or is back where the trip started.
 *
 * Every date is the local date at that end of the part, in its own zone. */

/** The ways of getting around, in display order. */
export const MODES = ['flight', 'train', 'ground', 'vehicle_hire'] as const;
export type Mode = (typeof MODES)[number];

const TRANSPORT: ReadonlySet<PlanType> = new Set<PlanType>(['flight', 'train', 'ground']);
const CONNECTION_MS = 6 * 60 * 60 * 1000;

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

function isCancelled(p: PlanPart): boolean {
  return p.status === 'cancelled' || p.flight?.flight_status === 'Cancelled';
}

function toTravelPart(p: PlanPart): TravelPart {
  const startDate = dayKey(p.start);
  const rawEnd = p.end ? dayKey(p.end) : startDate;
  const startMs = Date.parse(p.start.at);
  const endMs = p.end ? Date.parse(p.end.at) : startMs;
  return {
    part: p,
    tripId: p.trip_id ?? 0,
    type: p.type,
    startDate,
    endDate: rawEnd < startDate ? startDate : rawEnd,
    hasEnd: Boolean(p.end),
    startMs,
    endMs,
    from: placeOf(p.start_city, p.start_country, p.start_lat, p.start_lon),
    to: placeOf(p.end_city, p.end_country, p.end_lat, p.end_lon),
  };
}

/** The nights an accommodation part covers; none for anything else. */
export function accommodationNights(tp: TravelPart): string[] {
  if (tp.type !== 'hotel') return [];
  if (!tp.hasEnd) return [tp.startDate];
  return dateRange(tp.startDate, addDays(tp.endDate, -1));
}

/** The nights an overnight transport part covers; none for anything else. */
export function transportNights(tp: TravelPart): string[] {
  if (!isTransport(tp.type)) return [];
  return dateRange(tp.startDate, addDays(tp.endDate, -1));
}

/** Every night of a trip, whether or not anything covers it. */
export function tripNights(trip: PreparedTrip): string[] {
  return dateRange(trip.spanStart, addDays(trip.spanEnd, -1));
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
  const first = parts[0];
  const origin = isTransport(first.type) ? first.from?.key : undefined;
  parts.forEach((tp, i) => {
    const add = (date: string, place: Place | null) => {
      if (place) out.push({ date, tripId: tp.tripId, place });
    };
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
    if (p.dismissed_at) continue;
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
      countryCode: meta?.country_code,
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
