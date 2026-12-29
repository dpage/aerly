/** Natural Earth 110m country outlines (public domain), with the lowercase ISO
 * code in properties.iso. Served from web/public and fetched only when a map
 * is shown. Small countries missing at this scale still get city pins. */
export const COUNTRIES_URL = '/countries-110m.json';

/** The Equal Earth projection (Šavrič, Patterson and Jenny, 2018), scaled so
 * the world is 1 wide, with y growing downwards. Unlike the tiled map's
 * Mercator it does not blow up the far north. */
const [A1, A2, A3, A4] = [1.340264, -0.081106, 0.000893, 0.003796];
const M = Math.sqrt(3) / 2;
const RAD = Math.PI / 180;
const WIDTH = (2 * Math.PI) / (M * A1);

export function project(lon: number, lat: number): [number, number] {
  const t = Math.asin(M * Math.sin(lat * RAD));
  const t2 = t * t;
  const t6 = t2 * t2 * t2;
  const x = (lon * RAD * Math.cos(t)) / (M * (A1 + 3 * A2 * t2 + t6 * (7 * A3 + 9 * A4 * t2)));
  const y = t * (A1 + A2 * t2 + t6 * (A3 + A4 * t2));
  return [x / WIDTH + 0.5, -y / WIDTH];
}

export interface CountryShape {
  /** Lowercase ISO 3166-1 alpha-2, where the outline has one. */
  iso: string;
  /** SVG path data. */
  d: string;
}

/** The outlines as SVG paths for a world `width` units wide, with the equator
 * at y = 0. */
export function countryShapes(geo: GeoJSON.FeatureCollection, width: number): CountryShape[] {
  const ring = (points: GeoJSON.Position[]) =>
    points
      .map(([lon, lat], i) => {
        const [x, y] = project(lon, lat);
        return `${i === 0 ? 'M' : 'L'}${(x * width).toFixed(1)} ${(y * width).toFixed(1)}`;
      })
      .join('') + 'Z';
  return geo.features.map(({ geometry, properties }) => {
    const polygons =
      geometry.type === 'Polygon'
        ? [geometry.coordinates]
        : geometry.type === 'MultiPolygon'
          ? geometry.coordinates
          : [];
    return {
      iso: (properties as { iso?: string } | null)?.iso ?? '',
      d: polygons.flatMap((rings) => rings.map(ring)).join(''),
    };
  });
}
