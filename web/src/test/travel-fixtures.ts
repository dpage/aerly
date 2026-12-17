import type { PlanPart, PlanType, TravelHistoryResponse, TravelTrip } from '../api/types';
import { block } from './blocks';

/** A synthetic place for travel history fixtures: a real public city and its
 * coordinates, nothing tied to a person. */
export interface FixturePlace {
  city: string;
  country: string;
  lat: number;
  lon: number;
  tz: string;
}

export const LONDON: FixturePlace = {
  city: 'London',
  country: 'gb',
  lat: 51.47,
  lon: -0.45,
  tz: 'Europe/London',
};
export const PARIS: FixturePlace = {
  city: 'Paris',
  country: 'fr',
  lat: 49.01,
  lon: 2.55,
  tz: 'Europe/Paris',
};
export const LYON: FixturePlace = {
  city: 'Lyon',
  country: 'fr',
  lat: 45.76,
  lon: 4.84,
  tz: 'Europe/Paris',
};
export const ROME: FixturePlace = {
  city: 'Rome',
  country: 'it',
  lat: 41.8,
  lon: 12.25,
  tz: 'Europe/Rome',
};
export const NEW_YORK: FixturePlace = {
  city: 'New York',
  country: 'us',
  lat: 40.64,
  lon: -73.78,
  tz: 'America/New_York',
};
export const DUBAI: FixturePlace = {
  city: 'Dubai',
  country: 'ae',
  lat: 25.25,
  lon: 55.36,
  tz: 'Asia/Dubai',
};
export const ZAGREB: FixturePlace = {
  city: 'Zagreb',
  country: 'hr',
  lat: 45.74,
  lon: 16.07,
  tz: 'Europe/Zagreb',
};

export interface PartSpec {
  id?: number;
  trip?: number;
  type?: PlanType;
  /** Local wall-clock start, "YYYY-MM-DDTHH:MM", read in the start place's zone. */
  start: string;
  end?: string;
  from?: FixturePlace | null;
  to?: FixturePlace | null;
  over?: Partial<PlanPart>;
}

let nextId = 1000;

// The instant a local wall-clock time in tz stands for, as an ISO string.
function instantOf(local: string, tz: string): string {
  const guess = new Date(`${local}:00Z`);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(guess)
      .map((p) => [p.type, p.value]),
  );
  const shown = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
  return new Date(guess.getTime() - (shown - guess.getTime())).toISOString();
}

/** A synthetic plan part for the travel history. `from` defaults to London; a
 * single-place type's `to` defaults to its `from`. */
export function travelPart(spec: PartSpec): PlanPart {
  const type = spec.type ?? 'flight';
  const from = spec.from === undefined ? LONDON : spec.from;
  const single = !['flight', 'train', 'ground'].includes(type);
  const to = spec.to === undefined ? (single ? from : null) : spec.to;
  const startTz = from?.tz ?? 'UTC';
  const endTz = to?.tz ?? startTz;
  const startsAt = instantOf(spec.start, startTz);
  const endsAt = spec.end ? instantOf(spec.end, endTz) : undefined;
  const id = spec.id ?? nextId++;
  return {
    id,
    plan_id: id,
    trip_id: spec.trip ?? 1,
    type,
    seq: 0,
    starts_at: startsAt,
    ends_at: endsAt,
    start: block(startsAt, startTz),
    end: endsAt ? block(endsAt, endTz) : undefined,
    start_tz: startTz,
    end_tz: endTz,
    start_tz_source: 'confirmed',
    end_tz_source: 'confirmed',
    start_label: from?.city ?? '',
    start_lat: from?.lat,
    start_lon: from?.lon,
    start_address: '',
    end_label: to?.city ?? '',
    end_lat: to?.lat,
    end_lon: to?.lon,
    end_address: '',
    status: 'confirmed',
    effective_at: startsAt,
    start_city: from?.city,
    start_country: from?.country,
    end_city: to?.city,
    end_country: to?.country,
    ...spec.over,
  };
}

/** A synthetic travel payload; trips default to "Trip <id>" for every trip id
 * the parts mention. */
export function travelResponse(parts: PlanPart[], trips?: TravelTrip[]): TravelHistoryResponse {
  const ids = [...new Set(parts.map((p) => p.trip_id ?? 0))];
  return { trips: trips ?? ids.map((id) => ({ id, name: `Trip ${id}` })), parts };
}
