import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';

import { prepare } from '../../lib/travel/prepare';
import { buildRewind, type CardKind, type Rewind } from '../../lib/travel/rewind';
import { rewindSample } from '../../test/rewind-fixtures';
import CardArt from './CardArt';

const rewind = buildRewind(prepare(rewindSample()), 2026, '2026-12-17') as Rewind;
const shapes = ['us', 'fr', 'aq'].map((iso) => ({ iso, d: 'M0 0L1 0L1 1Z' }));

function draw(kind: CardKind, over: Partial<Rewind> = {}, outlines: typeof shapes | null = shapes) {
  return render(<CardArt kind={kind} rewind={{ ...rewind, ...over }} shapes={outlines} />)
    .container;
}
const headline = (over: Partial<Rewind['headline']>) => ({
  headline: { ...rewind.headline, ...over },
});

describe('CardArt', () => {
  it.each<CardKind>(['distance', 'compare', 'cities', 'map', 'summary', 'allTime'])(
    'draws the %s card with nothing from outside it',
    (kind) => {
      const svg = draw(kind).querySelector('svg');
      expect(svg).toHaveAttribute('aria-hidden', 'true');
      expect(svg?.querySelector('image, style, foreignObject, [class], [style]')).toBeNull();
      expect(svg).toHaveTextContent('Aerly Rewind');
      expect(svg).toHaveTextContent('Counted up to 17 Dec 2026');
    },
  );

  it('fills a globe for each lap of the Earth, up to fifteen', () => {
    const globes = (laps: number) =>
      draw('distance', headline({ miles: 24901 * laps })).querySelectorAll('ellipse').length;
    expect([0.6, 1, 2.5, 4, 7, 12, 40].map(globes)).toEqual([1, 1, 3, 4, 7, 12, 15]);
  });

  it('shades the countries visited and leaves Antarctica off unless visited', () => {
    const el = draw('map');
    expect(el.querySelectorAll('path')).toHaveLength(2);
    expect(el.querySelectorAll('[data-visited]')).toHaveLength(2);
    expect(el.querySelectorAll('circle')).toHaveLength(rewind.map.pins.length);
    const south = draw('map', { map: { ...rewind.map, countries: ['aq'] } });
    expect(south.querySelectorAll('path')).toHaveLength(3);
  });

  it('shows the counts and names alone without the outlines', () => {
    const el = draw('map', headline({ countries: 1, cities: 1 }), null);
    expect(el.querySelector('[data-testid="rewind-map"]')).toBeNull();
    expect(el).toHaveTextContent('1country1city');
    expect(el).toHaveTextContent('France');
  });

  it('uses the singular for one of a thing', () => {
    const one = { trips: 1, countries: 1, cities: 1, days: 1, nights: 1 };
    const el = draw('summary', { ...headline(one), busiestMonth: null });
    for (const t of ['1Trip', '1Country', '1City', '1Day away', '1Night away', 'NoneBusiest month'])
      expect(el).toHaveTextContent(t);
  });

  it('draws the way to the Moon only when there is a distance', () => {
    const all = rewind.allTime as NonNullable<Rewind['allTime']>;
    expect(draw('allTime').querySelector('[data-testid="moon-line"]')).not.toBeNull();
    const still = draw('allTime', { allTime: { ...all, headline: { ...all.headline, miles: 0 } } });
    expect(still.querySelector('[data-testid="moon-line"]')).toBeNull();
  });

  it('carries no date on a finished year', () => {
    expect(draw('summary', { partial: false })).not.toHaveTextContent('Counted up to');
  });
});
