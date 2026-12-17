import { describe, expect, it } from 'vitest';

import {
  formatCount,
  formatDate,
  formatDistance,
  formatDuration,
  formatMiles,
  plural,
} from './format';

describe('travel format helpers', () => {
  it('formats dates, counts and distances', () => {
    expect(formatDate('2026-12-17')).toBe('17 Dec 2026');
    expect(formatCount(1234.4)).toBe('1,234');
    expect(formatMiles(212)).toBe('212 mi');
    expect(formatDistance(0)).toBe('0 mi');
    expect(formatDistance(100)).toBe('100 mi · 161 km');
  });

  it('formats durations', () => {
    expect(formatDuration(0)).toBe('0h');
    expect(formatDuration(45)).toBe('45m');
    expect(formatDuration(120)).toBe('2h');
    expect(formatDuration(135)).toBe('2h 15m');
  });

  it('pluralises', () => {
    expect(plural(1, 'night')).toBe('1 night');
    expect(plural(3, 'night')).toBe('3 nights');
    expect(plural(2, 'city', 'cities')).toBe('2 cities');
  });
});
