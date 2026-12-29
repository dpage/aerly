import { describe, expect, it } from 'vitest';

import { countryShapes, project } from './world-map';

describe('project', () => {
  it('puts the world in a box one wide, the equator at 0 and north upwards', () => {
    expect(project(0, 0)).toEqual([0.5, -0]);
    expect(project(-180, 0)[0]).toBeCloseTo(0);
    expect(project(180, 0)[0]).toBeCloseTo(1);
    // Equal Earth is 2.05 times as wide as it is tall.
    expect(1 / (project(0, -90)[1] - project(0, 90)[1])).toBeCloseTo(2.05, 2);
    expect(project(0, 50)[1]).toBeLessThan(0);
  });
});

describe('countryShapes', () => {
  const square = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 0],
  ];
  const feature = (geometry: GeoJSON.Geometry, properties: GeoJSON.GeoJsonProperties) => ({
    type: 'Feature' as const,
    geometry,
    properties,
  });

  it('draws polygons and multipolygons, and nothing for anything else', () => {
    const shapes = countryShapes(
      {
        type: 'FeatureCollection',
        features: [
          feature({ type: 'Polygon', coordinates: [square] }, { iso: 'fr' }),
          feature({ type: 'MultiPolygon', coordinates: [[square], [square]] }, {}),
          feature({ type: 'Point', coordinates: [0, 0] }, null),
        ],
      },
      100,
    );
    expect(shapes.map((s) => s.iso)).toEqual(['fr', '', '']);
    expect(shapes[0].d).toMatch(/^M50\.0 -?0\.0L52\.\d -?0\.0L.*Z$/);
    expect(shapes[1].d).toBe(shapes[0].d.repeat(2));
    expect(shapes[2].d).toBe('');
  });
});
