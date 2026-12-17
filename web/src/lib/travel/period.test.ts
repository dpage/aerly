import { describe, expect, it } from 'vitest';

import {
  clampRange,
  deltaLabel,
  inRange,
  isEmptyRange,
  overlaps,
  periodRange,
  periodYear,
  previousRange,
} from './period';

const TODAY = '2026-12-17';

describe('periodRange', () => {
  it('turns each period into dates, clamped to the past', () => {
    expect(periodRange('thisYear', 'past', TODAY)).toEqual({ from: '2026-01-01', to: TODAY });
    expect(periodRange('lastYear', 'past', TODAY)).toEqual({
      from: '2025-01-01',
      to: '2025-12-31',
    });
    expect(periodRange('last12', 'past', TODAY)).toEqual({ from: '2025-12-18', to: TODAY });
    expect(periodRange('all', 'past', TODAY)).toEqual({ from: null, to: TODAY });
    expect(periodRange({ from: '2026-12-01', to: '2027-01-31' }, 'past', TODAY)).toEqual({
      from: '2026-12-01',
      to: TODAY,
    });
  });

  it('clamps upcoming to start tomorrow, and looks ahead for twelve months', () => {
    expect(periodRange('thisYear', 'upcoming', TODAY)).toEqual({
      from: '2026-12-18',
      to: '2026-12-31',
    });
    expect(periodRange('last12', 'upcoming', TODAY)).toEqual({
      from: '2026-12-18',
      to: '2027-12-17',
    });
    expect(periodRange('all', 'upcoming', TODAY)).toEqual({ from: '2026-12-18', to: null });
    expect(isEmptyRange(periodRange('lastYear', 'upcoming', TODAY))).toBe(true);
  });

  it('puts a custom range the right way round', () => {
    expect(periodRange({ from: '2024-05-01', to: '2024-04-01' }, 'past', TODAY)).toEqual({
      from: '2024-04-01',
      to: '2024-05-01',
    });
  });
});

describe('range helpers', () => {
  it('tests membership, overlap and emptiness with open ends', () => {
    expect(inRange('2025-01-01', { from: null, to: null })).toBe(true);
    expect(inRange('2025-01-01', { from: '2025-01-02', to: null })).toBe(false);
    expect(inRange('2025-01-03', { from: null, to: '2025-01-02' })).toBe(false);
    expect(overlaps('2025-01-01', '2025-01-05', { from: '2025-01-05', to: null })).toBe(true);
    expect(overlaps('2025-01-01', '2025-01-05', { from: '2025-01-06', to: null })).toBe(false);
    expect(overlaps('2025-01-01', '2025-01-05', { from: null, to: '2024-12-31' })).toBe(false);
    // An empty range overlaps nothing, even a span that straddles it.
    expect(overlaps('2025-01-01', '2025-01-05', { from: '2025-01-04', to: '2025-01-02' })).toBe(
      false,
    );
    expect(isEmptyRange({ from: null, to: '2025-01-01' })).toBe(false);
    expect(isEmptyRange({ from: '2025-01-01', to: '2025-01-01' })).toBe(false);
  });

  it('narrows one range by another', () => {
    expect(
      clampRange({ from: '2025-01-01', to: '2025-12-31' }, { from: '2025-06-01', to: null }),
    ).toEqual({ from: '2025-06-01', to: '2025-12-31' });
    expect(clampRange({ from: null, to: '2025-12-31' }, { from: null, to: '2025-06-30' })).toEqual({
      from: null,
      to: '2025-06-30',
    });
  });
});

describe('previousRange and deltaLabel', () => {
  it('compares a calendar year with the same dates a year earlier', () => {
    expect(previousRange('thisYear', { from: '2026-01-01', to: TODAY }, TODAY)).toEqual({
      from: '2025-01-01',
      to: '2025-12-17',
    });
    expect(previousRange('lastYear', { from: '2025-01-01', to: '2025-12-31' }, TODAY)).toEqual({
      from: '2024-01-01',
      to: '2024-12-31',
    });
    expect(deltaLabel('thisYear', TODAY)).toBe('on 2025');
    expect(deltaLabel('lastYear', TODAY)).toBe('on 2024');
  });

  it('treats a custom period of exactly one calendar year as that year', () => {
    const y2024 = { from: '2024-01-01', to: '2024-12-31' };
    expect(previousRange(y2024, y2024, TODAY)).toEqual({ from: '2023-01-01', to: '2023-12-31' });
    expect(deltaLabel(y2024, TODAY)).toBe('on 2023');
    // The current year, clicked on the chart, is clamped to today like "This year".
    expect(
      previousRange(
        { from: '2026-01-01', to: '2026-12-31' },
        { from: '2026-01-01', to: TODAY },
        TODAY,
      ),
    ).toEqual({ from: '2025-01-01', to: '2025-12-17' });
    expect(periodYear('thisYear')).toBeNull();
    expect(periodYear({ from: '2024-01-01', to: '2024-12-30' })).toBeNull();
  });

  it('compares other periods with the same number of days just before', () => {
    expect(previousRange('last12', { from: '2025-12-18', to: TODAY }, TODAY)).toEqual({
      from: '2024-12-18',
      to: '2025-12-17',
    });
    expect(
      previousRange(
        { from: '2026-03-01', to: '2026-03-10' },
        { from: '2026-03-01', to: '2026-03-10' },
        TODAY,
      ),
    ).toEqual({ from: '2026-02-19', to: '2026-02-28' });
    expect(deltaLabel('last12', TODAY)).toBe('on the previous 12 months');
    expect(deltaLabel({ from: '2026-03-01', to: '2026-03-10' }, TODAY)).toBe(
      'on the previous period',
    );
  });

  it('has nothing to compare for all time, an open or an empty range', () => {
    expect(previousRange('all', { from: null, to: TODAY }, TODAY)).toBeNull();
    expect(deltaLabel('all', TODAY)).toBeNull();
    expect(previousRange('lastYear', { from: '2026-12-18', to: '2025-12-31' }, TODAY)).toBeNull();
    expect(previousRange('last12', { from: '2026-12-18', to: null }, TODAY)).toBeNull();
  });
});
