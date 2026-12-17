import { useEffect, useRef } from 'react';
import maplibregl, {
  type FilterSpecification,
  type GeoJSONSource,
  type LngLatBoundsLike,
  type Map as MlMap,
} from 'maplibre-gl';
import { Box } from '@mui/material';

import type { MapData, MapPin } from '../../lib/travel/figures';
import { osmRasterStyle } from '../../lib/map-style';
import { plural } from './format';

/** Natural Earth 110m country outlines (public domain), with the lowercase ISO
 * code in properties.iso. Served from web/public and fetched only when the map
 * is shown. Small countries missing at this scale still get city pins. */
export const COUNTRIES_URL = '/countries-110m.json';

const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
const COUNTRY_LAYER = 'travel-countries';
const PIN_LAYER = 'travel-pins';

function countryFilter(codes: string[]): FilterSpecification {
  return ['in', ['get', 'iso'], ['literal', codes]];
}

function pinCollection(pins: MapPin[]): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: pins.map((p) => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [p.lon, p.lat] },
      properties: { name: p.name, trips: p.trips },
    })),
  };
}

/** Shade the countries and fit the view to the pins. */
function apply(map: MlMap, data: MapData) {
  map.setFilter(COUNTRY_LAYER, countryFilter(data.countries));
  (map.getSource('travel-pins') as GeoJSONSource).setData(pinCollection(data.pins));
  if (data.pins.length === 0) return;
  let [minLng, minLat, maxLng, maxLat] = [180, 90, -180, -90];
  for (const p of data.pins) {
    minLng = Math.min(minLng, p.lon);
    minLat = Math.min(minLat, p.lat);
    maxLng = Math.max(maxLng, p.lon);
    maxLat = Math.max(maxLat, p.lat);
  }
  map.fitBounds(
    [
      [minLng, minLat],
      [maxLng, maxLat],
    ] as LngLatBoundsLike,
    { padding: 40, maxZoom: 6, duration: 0 },
  );
}

/** The countries visited, shaded, with a pin per city. */
export default function TravelMap({ data }: { data: MapData }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MlMap | null>(null);
  const dataRef = useRef(data);
  dataRef.current = data;

  useEffect(() => {
    let alive = true;
    const map = new maplibregl.Map({
      container: containerRef.current as HTMLElement,
      style: osmRasterStyle,
      center: [0, 30],
      zoom: 1,
      attributionControl: false,
    });
    map.addControl(
      new maplibregl.AttributionControl({
        compact: true,
        customAttribution:
          'Countries: <a href="https://www.naturalearthdata.com/">Natural Earth</a>',
      }),
    );
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    map.on('load', () => {
      map.addSource('travel-countries', { type: 'geojson', data: EMPTY });
      map.addLayer({
        id: COUNTRY_LAYER,
        type: 'fill',
        source: 'travel-countries',
        paint: { 'fill-color': '#1976d2', 'fill-opacity': 0.35 },
        filter: countryFilter([]),
      });
      map.addSource('travel-pins', { type: 'geojson', data: EMPTY });
      map.addLayer({
        id: PIN_LAYER,
        type: 'circle',
        source: 'travel-pins',
        paint: {
          'circle-radius': 5,
          'circle-color': '#d32f2f',
          'circle-stroke-color': '#ffffff',
          'circle-stroke-width': 1.5,
        },
      });
      map.on('click', PIN_LAYER, (e) => {
        const f = e.features?.[0];
        if (!f) return;
        const { name, trips } = f.properties as { name: string; trips: number };
        const el = document.createElement('div');
        el.textContent = `${name}: ${plural(trips, 'trip')}`;
        new maplibregl.Popup({ closeButton: false })
          .setLngLat(e.lngLat)
          .setDOMContent(el)
          .addTo(map);
      });
      mapRef.current = map;
      apply(map, dataRef.current);
      // The outlines are fetched after the map is up, so a slow or failed
      // fetch only leaves the countries unshaded; the pins still show.
      fetch(COUNTRIES_URL)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((geo: GeoJSON.FeatureCollection) => {
          if (alive) (map.getSource('travel-countries') as GeoJSONSource).setData(geo);
        })
        .catch(() => undefined);
    });
    return () => {
      alive = false;
      mapRef.current = null;
      map.remove();
    };
  }, []);

  useEffect(() => {
    if (mapRef.current) apply(mapRef.current, data);
  }, [data]);

  return (
    <Box
      ref={containerRef}
      data-testid="travel-map"
      sx={{ height: { xs: 260, sm: 360 }, width: '100%', borderRadius: 1, overflow: 'hidden' }}
    />
  );
}
