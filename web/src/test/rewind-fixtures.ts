import type { PlanPart, TravelHistoryResponse } from '../api/types';
import {
  DUBAI,
  LYON,
  NEW_YORK,
  PARIS,
  ROME,
  travelPart,
  travelResponse,
  type FixturePlace,
} from './travel-fixtures';

/** A synthetic trip: out from London, a hotel and back again. */
function trip(id: number, to: FixturePlace, out: string, back: string): PlanPart[] {
  return [
    travelPart({ trip: id, start: `${out}T08:00`, end: `${out}T18:00`, to }),
    travelPart({
      trip: id,
      type: 'hotel',
      start: `${out}T19:00`,
      end: `${back}T08:00`,
      from: to,
      over: { hotel: { property_name: 'Test Hotel', kind: 'Hotel' } } as Partial<PlanPart>,
    }),
    travelPart({ trip: id, start: `${back}T10:00`, end: `${back}T20:00`, from: to, to: null }),
  ];
}

/** Trips either side of 17 December 2026. 2025 has one before that date in the
 * year and one after it; 2026 has two before it and one still to come. */
export function rewindSample(): TravelHistoryResponse {
  return travelResponse([
    ...trip(1, PARIS, '2024-06-03', '2024-06-05'),
    ...trip(2, ROME, '2025-03-03', '2025-03-06'),
    ...trip(3, DUBAI, '2025-12-20', '2025-12-27'),
    ...trip(4, NEW_YORK, '2026-05-01', '2026-05-08'),
    ...trip(5, LYON, '2026-12-15', '2026-12-20'),
    ...trip(6, PARIS, '2026-12-28', '2026-12-30'),
  ]);
}
