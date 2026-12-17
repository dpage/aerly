import { describe, expect, it } from 'vitest';

import { addDays, dateRange, daysBetween, todayIn, yearOf, yearRange } from './dates';

describe('date strings', () => {
  it('adds and subtracts days across month, year and leap boundaries', () => {
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29');
    expect(addDays('2024-02-29', 1)).toBe('2024-03-01');
    expect(addDays('2025-01-01', -1)).toBe('2024-12-31');
    expect(addDays('2025-03-30', 0)).toBe('2025-03-30');
  });

  it('lists an inclusive range, and nothing when it runs backwards', () => {
    expect(dateRange('2025-12-30', '2026-01-02')).toEqual([
      '2025-12-30',
      '2025-12-31',
      '2026-01-01',
      '2026-01-02',
    ]);
    expect(dateRange('2025-01-01', '2025-01-01')).toEqual(['2025-01-01']);
    expect(dateRange('2025-01-02', '2025-01-01')).toEqual([]);
  });

  it('counts whole days between two dates', () => {
    expect(daysBetween('2025-01-01', '2025-01-01')).toBe(0);
    expect(daysBetween('2025-01-01', '2025-03-01')).toBe(59);
    expect(daysBetween('2025-03-01', '2025-01-01')).toBe(-59);
  });

  it('gives the date in a zone', () => {
    const at = new Date('2025-06-01T23:30:00Z');
    expect(todayIn('UTC', at)).toBe('2025-06-01');
    expect(todayIn('Asia/Tokyo', at)).toBe('2025-06-02');
  });

  it('gives a year and its first and last day', () => {
    expect(yearOf('2025-06-01')).toBe(2025);
    expect(yearRange(2024)).toEqual({ from: '2024-01-01', to: '2024-12-31' });
  });
});
