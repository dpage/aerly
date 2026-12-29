import { describe, expect, it } from 'vitest';

import { prepare } from '../../lib/travel/prepare';
import { buildRewind, type Rewind } from '../../lib/travel/rewind';
import { rewindSample } from '../../test/rewind-fixtures';
import { fitSize, textWidth, truncate, wrap } from './svg-text';
import { cardText, cityDetail, compareLabels } from './text';

const build = (year: number, today: string) =>
  buildRewind(prepare(rewindSample()), year, today) as Rewind;
const partial = build(2026, '2026-12-17');
const whole = build(2025, '2026-12-17');

const withMiles = (r: Rewind, miles: number): Rewind => ({
  ...r,
  headline: { ...r.headline, miles },
  allTime: r.allTime && { ...r.allTime, headline: { ...r.allTime.headline, miles } },
});
const withDays = (r: Rewind, now: number, before: number): Rewind => ({
  ...r,
  headline: { ...r.headline, days: now },
  previous: r.previous && { ...r.previous, days: before },
});

describe('cardText', () => {
  it.each([
    [100, "That's under 1% of a lap of the Earth."],
    [12450, "That's 50% of a lap of the Earth."],
    [24900, "That's 99% of a lap of the Earth."],
    [49802, "That's 2.0 laps of the Earth."],
  ])('puts %i miles in laps of the Earth', (miles, remark) => {
    expect(cardText('distance', withMiles(whole, miles)).remark).toBe(remark);
  });

  it.each([
    [0, undefined],
    [119427, "That's 50% of the way to the Moon."],
    [477710, "That's 2.0 times the distance to the Moon."],
  ])('puts %i miles all time against the way to the Moon', (miles, remark) => {
    expect(cardText('allTime', withMiles(whole, miles)).remark).toBe(remark);
  });

  it('compares the days away, saying when the year is not over', () => {
    const title = (r: Rewind) => cardText('compare', r).title;
    expect(title(withDays(whole, 5, 4))).toBe('You were away for 1 more day than in 2024.');
    expect(title(withDays(whole, 4, 7))).toBe('You were away for 3 fewer days than in 2024.');
    expect(title(withDays(whole, 4, 4))).toBe('You were away for as many days as in 2024.');
    expect(title(withDays(partial, 9, 4))).toBe(
      'You were away for 5 more days than by this point in 2025.',
    );
  });

  it('dates a year in progress on its own cards, and all time always', () => {
    expect(cardText('summary', partial).lines).toContain('Counted up to 17 Dec 2026');
    expect(cardText('summary', whole).lines.join()).not.toContain('Counted up to');
    expect(cardText('allTime', whole).lines).toContain('Counted up to 17 Dec 2026');
  });

  it('leaves the busiest month out when there is none', () => {
    expect(cardText('summary', whole).lines.join()).toContain('Busiest month: ');
    expect(cardText('summary', { ...whole, busiestMonth: null }).lines.join()).not.toContain(
      'Busiest month',
    );
  });
});

describe('compareLabels', () => {
  it('names the years, up to the same date in one still running', () => {
    expect(compareLabels(whole)).toEqual({ now: '2025', before: '2024' });
    expect(compareLabels(partial)).toEqual({ now: '2026 to 17 Dec', before: '2025 to 17 Dec' });
    expect(compareLabels({ ...partial, year: 2028, through: '2028-02-29' })).toEqual({
      now: '2028 to 29 Feb',
      before: '2027 to 28 Feb',
    });
  });
});

describe('cityDetail', () => {
  it('gives the nights only when there are any', () => {
    const [city] = whole.topCities;
    expect(cityDetail({ ...city, trips: 1, nights: 3 })).toBe('1 trip, 3 nights');
    expect(cityDetail({ ...city, trips: 2, nights: 0 })).toBe('2 trips');
  });
});

describe('fitting text', () => {
  it('counts Chinese, Japanese and Korean characters as full squares', () => {
    expect(textWidth('東京', 10)).toBe(20);
  });

  it('leaves text that fits and cuts text that does not', () => {
    expect(truncate('Rome', 10, 100)).toBe('Rome');
    const cut = truncate('Llanfairpwllgwyngyll', 10, 60);
    expect(cut).toMatch(/^Llan.*…$/);
    expect(textWidth(cut, 10)).toBeLessThanOrEqual(60);
  });

  it('shrinks to fit, between the limits', () => {
    expect(fitSize('Rome', 40, 10, 1000)).toBe(40);
    expect(fitSize('Rome', 40, 10, 1)).toBe(10);
    expect(fitSize('Rome', 40, 10, 50)).toBeGreaterThan(10);
  });

  it('breaks between words, ending the last line allowed with an ellipsis', () => {
    expect(wrap('one two three', 10, 45)).toEqual(['one two', 'three']);
    expect(wrap('one two three four', 10, 45, 2)).toEqual(['one two', 'three fo…']);
  });
});
