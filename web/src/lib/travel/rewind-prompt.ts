import { yearOf } from './dates';

/** The year the trip list offers a Rewind for: the year in progress from
 * 26 December, then the year just ended until 31 January; otherwise null. */
export function promptYear(today: string): number | null {
  const monthDay = today.slice(5);
  if (monthDay >= '12-26') return yearOf(today);
  if (monthDay <= '01-31') return yearOf(today) - 1;
  return null;
}
