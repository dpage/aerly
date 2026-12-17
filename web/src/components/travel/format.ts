import { DateTime } from 'luxon';

/** "17 Dec 2026" for a "YYYY-MM-DD" date. */
export function formatDate(d: string): string {
  return DateTime.fromISO(d, { zone: 'utc' }).toFormat('d LLL yyyy');
}

export function formatCount(n: number): string {
  return Math.round(n).toLocaleString('en-GB');
}

export function formatMiles(miles: number): string {
  return `${formatCount(miles)} mi`;
}

/** Miles given in kilometres, e.g. "1,986 km". */
export function formatKm(miles: number): string {
  return `${formatCount(miles * 1.609344)} km`;
}

/** Miles with kilometres alongside, e.g. "1,234 mi · 1,986 km". */
export function formatDistance(miles: number): string {
  if (miles <= 0) return '0 mi';
  return `${formatMiles(miles)} · ${formatKm(miles)}`;
}

export function formatDuration(minutes: number): string {
  if (minutes <= 0) return '0h';
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

/** "1 night", "3 nights". */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${formatCount(n)} ${n === 1 ? one : many}`;
}

/** "+3 on 2025", "−120 mi on the previous period", "Same as 2025". */
export function deltaText(
  now: number,
  before: number,
  label: string,
  format: (n: number) => string = formatCount,
): string {
  const diff = Math.round(now) - Math.round(before);
  if (diff === 0) return `Same as ${label.replace(/^on /, '')}`;
  return `${diff > 0 ? '+' : '−'}${format(Math.abs(diff))} ${label}`;
}
