import { airlineOf } from '../flight-ident';
import { greatCircleMiles } from '../great-circle';
import { countryName } from './countries';
import { dateRange, yearOf, yearRange } from './dates';
import {
  clampRange,
  deltaLabel,
  inRange,
  overlaps,
  periodRange,
  previousRange,
  whenRange,
  type DateRange,
  type Period,
  type When,
} from './period';
import {
  MODES,
  accommodationNights,
  isMode,
  transportNights,
  tripNights,
  type Mode,
  type Prepared,
  type PreparedTrip,
  type TravelPart,
} from './prepare';

/** The travel history's figures for one set of filters. Every date-keyed
 * figure counts when its date is inside the range: a night by its evening
 * date, a day by its date, a visit by the part's date at that end, and a
 * distance by the part's start date. A trip is in the range when any of its
 * dates is. */

export interface Filters {
  period: Period;
  when: When;
  search: string;
}

const EARTH_CIRCUMFERENCE_MI = 24901;
const NO_KIND = 'Accommodation';

/** Trips with a counted visit whose city name, country name or exact country
 * code matches the search, case-insensitively. A blank search keeps them all. */
export function searchTrips(trips: PreparedTrip[], query: string): PreparedTrip[] {
  const q = query.trim().toLowerCase();
  if (!q) return trips;
  return trips.filter((t) =>
    t.visits.some(
      ({ place }) =>
        place.country === q ||
        place.city.toLowerCase().includes(q) ||
        countryName(place.country).toLowerCase().includes(q),
    ),
  );
}

/** The trips with at least one date inside the range. */
export function tripsInRange(trips: PreparedTrip[], range: DateRange): PreparedTrip[] {
  return trips.filter((t) => overlaps(t.spanStart, t.spanEnd, range));
}

/** Great-circle miles between a part's two ends; 0 without both. */
export function partMiles(tp: TravelPart): number {
  const { start_lat, start_lon, end_lat, end_lon } = tp.part;
  if (start_lat == null || start_lon == null || end_lat == null || end_lon == null) return 0;
  return greatCircleMiles(start_lat, start_lon, end_lat, end_lon);
}

function partsOf(trips: PreparedTrip[]): TravelPart[] {
  return trips.flatMap((t) => t.parts);
}

/** Every night away inside the range, and those with accommodation or
 * overnight transport recorded. */
export function nightSets(
  trips: PreparedTrip[],
  range: DateRange,
): { all: Set<string>; covered: Set<string> } {
  const all = new Set<string>();
  const covered = new Set<string>();
  for (const t of trips) {
    for (const d of tripNights(t)) if (inRange(d, range)) all.add(d);
    for (const tp of t.parts) {
      for (const d of [...accommodationNights(tp), ...transportNights(tp)]) {
        if (!inRange(d, range)) continue;
        all.add(d);
        covered.add(d);
      }
    }
  }
  return { all, covered };
}

/** Every date away inside the range. */
export function daySet(trips: PreparedTrip[], range: DateRange): Set<string> {
  const days = new Set<string>();
  for (const t of trips) {
    for (const d of dateRange(t.spanStart, t.spanEnd)) if (inRange(d, range)) days.add(d);
  }
  return days;
}

export interface Headline {
  trips: number;
  nights: number;
  /** Nights away with neither accommodation nor overnight transport. */
  noAccommodationNights: number;
  days: number;
  countries: number;
  cities: number;
  /** Distance by every way of getting around, in miles. */
  miles: number;
}

export function headline(trips: PreparedTrip[], range: DateRange): Headline {
  const nights = nightSets(trips, range);
  const countries = new Set<string>();
  const cities = new Set<string>();
  for (const t of trips) {
    for (const v of t.visits) {
      if (!inRange(v.date, range)) continue;
      countries.add(v.place.country);
      if (v.place.city) cities.add(v.place.key);
    }
  }
  let miles = 0;
  for (const tp of partsOf(trips)) {
    if (isMode(tp.type) && inRange(tp.startDate, range)) miles += partMiles(tp);
  }
  return {
    trips: tripsInRange(trips, range).length,
    nights: nights.all.size,
    noAccommodationNights: nights.all.size - nights.covered.size,
    days: daySet(trips, range).size,
    countries: countries.size,
    cities: cities.size,
    miles,
  };
}

export interface YearRow {
  year: number;
  nights: number;
  trips: number;
  countries: number;
  miles: number;
}

/** One row per calendar year from the earliest to the latest year with any
 * travel in the past or upcoming view; years with none in between show zero. */
export function yearByYear(trips: PreparedTrip[], when: When, today: string): YearRow[] {
  const allowed = whenRange(when, today);
  const inView = tripsInRange(trips, allowed);
  if (inView.length === 0) return [];
  const first = inView.reduce((m, t) => (t.spanStart < m ? t.spanStart : m), inView[0].spanStart);
  const last = inView.reduce((m, t) => (t.spanEnd > m ? t.spanEnd : m), inView[0].spanEnd);
  const span = clampRange({ from: first, to: last }, allowed) as { from: string; to: string };
  const rows: YearRow[] = [];
  for (let y = yearOf(span.from); y <= yearOf(span.to); y++) {
    const h = headline(trips, clampRange(yearRange(y), allowed));
    rows.push({
      year: y,
      nights: h.nights,
      trips: h.trips,
      countries: h.countries,
      miles: h.miles,
    });
  }
  return rows;
}

export interface PlaceRow {
  /** The country code, or "country|city". */
  key: string;
  name: string;
  countryCode: string;
  trips: number;
  /** Accommodation nights there. */
  nights: number;
  /** The latest date with a visit or a night there. */
  lastVisit: string;
  tripIds: number[];
}

interface PlaceAcc {
  row: PlaceRow;
  trips: Set<number>;
  nights: Set<string>;
}

/** Countries and cities visited inside the range, most-visited first. */
export function places(
  trips: PreparedTrip[],
  range: DateRange,
): { countries: PlaceRow[]; cities: PlaceRow[] } {
  const countries = new Map<string, PlaceAcc>();
  const cities = new Map<string, PlaceAcc>();
  const touch = (
    map: Map<string, PlaceAcc>,
    key: string,
    name: string,
    code: string,
    tripId: number,
    date: string,
  ): PlaceAcc => {
    let acc = map.get(key);
    if (!acc) {
      acc = {
        row: { key, name, countryCode: code, trips: 0, nights: 0, lastVisit: date, tripIds: [] },
        trips: new Set(),
        nights: new Set(),
      };
      map.set(key, acc);
    }
    acc.trips.add(tripId);
    if (date > acc.row.lastVisit) acc.row.lastVisit = date;
    return acc;
  };
  for (const t of trips) {
    for (const v of t.visits) {
      if (!inRange(v.date, range)) continue;
      const { country, city, key } = v.place;
      touch(countries, country, countryName(country), country, t.id, v.date);
      if (city) touch(cities, key, city, country, t.id, v.date);
    }
    for (const tp of t.parts) {
      if (!tp.from) continue;
      const { country, city, key } = tp.from;
      for (const d of accommodationNights(tp)) {
        if (!inRange(d, range)) continue;
        touch(countries, country, countryName(country), country, t.id, d).nights.add(d);
        if (city) touch(cities, key, city, country, t.id, d).nights.add(d);
      }
    }
  }
  const rows = (map: Map<string, PlaceAcc>): PlaceRow[] =>
    [...map.values()]
      .map(({ row, trips: ids, nights }) => ({
        ...row,
        trips: ids.size,
        nights: nights.size,
        tripIds: [...ids],
      }))
      .sort((a, b) => b.trips - a.trips || b.nights - a.nights || a.name.localeCompare(b.name));
  return { countries: rows(countries), cities: rows(cities) };
}

export interface ModeRow {
  count: number;
  miles: number;
}

export interface FlightHighlights {
  minutes: number;
  airports: number;
  mostVisited: { iata: string; count: number } | null;
  airlines: number;
  /** Only the IATA code is known (e.g. "BA"), not the carrier's name. */
  mostAirline: { code: string; count: number } | null;
  longest: { ident: string; origin: string; dest: string; miles: number } | null;
  /** Flight miles as laps of the Earth; the page hides it under 0.1. */
  earthLaps: number;
}

// Minutes in the air from the flight's actual times when both are known, else
// its timetable.
function flightMinutes(tp: TravelPart): number {
  const f = tp.part.flight;
  if (!f) return 0;
  const useActuals = f.actual_out != null && f.actual_in != null;
  const out = useActuals ? f.actual_out : f.scheduled_out;
  const inT = useActuals ? f.actual_in : f.scheduled_in;
  if (!out || !inT) return 0;
  const ms = new Date(inT).getTime() - new Date(out).getTime();
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return Math.round(ms / 60000);
}

// The entry with the highest count, ties broken alphabetically so the result
// is stable.
function topOf(counts: Map<string, number>): { key: string; count: number } | null {
  let best: { key: string; count: number } | null = null;
  for (const [key, count] of counts) {
    if (best === null || count > best.count || (count === best.count && key < best.key)) {
      best = { key, count };
    }
  }
  return best;
}

function bump(counts: Map<string, number>, key: string | null | undefined): void {
  if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
}

function flightHighlights(flights: TravelPart[], flightMiles: number): FlightHighlights {
  const airports = new Map<string, number>();
  const airlines = new Map<string, number>();
  let minutes = 0;
  let longest: { tp: TravelPart; miles: number } | null = null;
  for (const tp of flights) {
    const f = tp.part.flight;
    minutes += flightMinutes(tp);
    bump(airports, f?.origin_iata);
    bump(airports, f?.dest_iata);
    bump(airlines, f ? airlineOf(f.ident) : null);
    const miles = partMiles(tp);
    if (
      miles > 0 &&
      (longest === null ||
        miles > longest.miles ||
        (miles === longest.miles && tp.startMs > longest.tp.startMs))
    ) {
      longest = { tp, miles };
    }
  }
  const visited = topOf(airports);
  const airline = topOf(airlines);
  return {
    minutes,
    airports: airports.size,
    mostVisited: visited && { iata: visited.key, count: visited.count },
    airlines: airlines.size,
    mostAirline: airline && { code: airline.key, count: airline.count },
    longest: longest && {
      ident: longest.tp.part.flight?.ident || longest.tp.part.title || '',
      origin: longest.tp.part.flight?.origin_iata || longest.tp.part.start_label,
      dest: longest.tp.part.flight?.dest_iata || longest.tp.part.end_label,
      miles: longest.miles,
    },
    earthLaps: flightMiles / EARTH_CIRCUMFERENCE_MI,
  };
}

export interface GettingAround {
  modes: Record<Mode, ModeRow>;
  flights: FlightHighlights;
}

/** Each way of getting around that started inside the range: how many and how
 * far, with the flight details the old Statistics dialog showed. */
export function gettingAround(trips: PreparedTrip[], range: DateRange): GettingAround {
  const modes = Object.fromEntries(MODES.map((m) => [m, { count: 0, miles: 0 }])) as Record<
    Mode,
    ModeRow
  >;
  const flights: TravelPart[] = [];
  for (const tp of partsOf(trips)) {
    if (!isMode(tp.type) || !inRange(tp.startDate, range)) continue;
    modes[tp.type].count += 1;
    modes[tp.type].miles += partMiles(tp);
    if (tp.type === 'flight') flights.push(tp);
  }
  return { modes, flights: flightHighlights(flights, modes.flight.miles) };
}

export interface Stays {
  byKind: { kind: string; nights: number }[];
  mostStayed: { name: string; nights: number } | null;
  longest: { name: string; nights: number; tripId: number; from: string; to: string } | null;
}

/** The property an accommodation part names: its property name, else the
 * plan's title, else its place label. */
export function propertyName(tp: TravelPart): string {
  return tp.part.hotel?.property_name || tp.part.title || tp.part.start_label || NO_KIND;
}

/** Accommodation nights inside the range, by kind and by property. */
export function stays(trips: PreparedTrip[], range: DateRange): Stays {
  const byKind = new Map<string, number>();
  const byProperty = new Map<string, number>();
  let longest: Stays['longest'] = null;
  for (const tp of partsOf(trips)) {
    const nights = accommodationNights(tp).filter((d) => inRange(d, range));
    if (nights.length === 0) continue;
    const kind = tp.part.hotel?.kind || NO_KIND;
    const name = propertyName(tp);
    byKind.set(kind, (byKind.get(kind) ?? 0) + nights.length);
    byProperty.set(name, (byProperty.get(name) ?? 0) + nights.length);
    if (longest === null || nights.length > longest.nights) {
      longest = {
        name,
        nights: nights.length,
        tripId: tp.tripId,
        from: nights[0],
        to: nights[nights.length - 1],
      };
    }
  }
  let mostStayed: Stays['mostStayed'] = null;
  for (const [name, nights] of byProperty) {
    if (mostStayed === null || nights > mostStayed.nights) mostStayed = { name, nights };
  }
  return {
    byKind: [...byKind]
      .map(([kind, nights]) => ({ kind, nights }))
      .sort((a, b) => b.nights - a.nights || a.kind.localeCompare(b.kind)),
    mostStayed,
    longest,
  };
}

export interface MapPin {
  key: string;
  name: string;
  lat: number;
  lon: number;
  trips: number;
}

export interface MapData {
  /** Lowercase ISO codes of the countries visited. */
  countries: string[];
  pins: MapPin[];
}

/** The visited countries and a pin per city visited, at the coordinates of
 * the first counted end there. */
export function mapData(trips: PreparedTrip[], range: DateRange): MapData {
  const countries = new Set<string>();
  const pins = new Map<string, MapPin & { ids: Set<number> }>();
  for (const t of trips) {
    for (const { date, place } of t.visits) {
      if (!inRange(date, range)) continue;
      countries.add(place.country);
      if (!place.city || place.lat == null || place.lon == null) continue;
      const pin = pins.get(place.key) ?? {
        key: place.key,
        name: place.city,
        lat: place.lat,
        lon: place.lon,
        trips: 0,
        ids: new Set<number>(),
      };
      pin.ids.add(t.id);
      pins.set(place.key, pin);
    }
  }
  return {
    countries: [...countries].sort(),
    pins: [...pins.values()].map(({ ids, ...pin }) => ({ ...pin, trips: ids.size })),
  };
}

export interface Report {
  range: DateRange;
  /** The trips the search keeps, whatever their dates. */
  searched: PreparedTrip[];
  /** Of those, the trips inside the range. */
  trips: PreparedTrip[];
  headline: Headline;
  /** The previous period's headline, with what it is labelled; null when
   * there is nothing to compare. */
  previous: { headline: Headline; label: string } | null;
  years: YearRow[];
  places: { countries: PlaceRow[]; cities: PlaceRow[] };
  gettingAround: GettingAround;
  stays: Stays;
  map: MapData;
  /** Cancelled parts inside the range, which are not counted. */
  cancelled: number;
}

/** Every figure on the travel history page for one set of filters. Today is
 * the viewer's local date. */
export function buildReport(prep: Prepared, filters: Filters, today: string): Report {
  const range = periodRange(filters.period, filters.when, today);
  const searched = searchTrips(prep.trips, filters.search);
  const kept = new Set(searched.map((t) => t.id));
  const prevRange = previousRange(filters.period, range);
  const label = deltaLabel(filters.period, today);
  return {
    range,
    searched,
    trips: tripsInRange(searched, range),
    headline: headline(searched, range),
    previous: prevRange && label ? { headline: headline(searched, prevRange), label } : null,
    years: yearByYear(searched, filters.when, today),
    places: places(searched, range),
    gettingAround: gettingAround(searched, range),
    stays: stays(searched, range),
    map: mapData(searched, range),
    cancelled: prep.cancelled.filter(
      (c) => inRange(c.date, range) && (filters.search.trim() === '' || kept.has(c.tripId)),
    ).length,
  };
}
