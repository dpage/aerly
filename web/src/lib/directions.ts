// Deep links that open a native maps app with turn-by-turn directions to a
// plan's location. We only ever supply the destination; every maps app fills in
// the origin from the device's own current location, so there's no need for the
// browser Geolocation API (and no permission prompt).

import type { MapsProvider, RideService } from '../api/types';

export type { MapsProvider, RideService };

/** Where to route to. Coordinates are preferred (unambiguous); the text query
 * (a place name or address) is the fallback when a plan has no coordinates. */
export interface DirectionsTarget {
  lat?: number | null;
  lon?: number | null;
  query?: string;
}

/** The maps apps offered, in menu order, with their display labels. */
export const MAPS_PROVIDERS: { value: MapsProvider; label: string }[] = [
  { value: 'apple', label: 'Apple Maps' },
  { value: 'google', label: 'Google Maps' },
  { value: 'waze', label: 'Waze' },
];

/** True when the target has something routable: coordinates, or a non-blank
 * query. Used to decide whether to show the Directions control at all. */
export function canRouteTo(t: DirectionsTarget): boolean {
  return hasCoords(t) || (t.query ?? '').trim() !== '';
}

function hasCoords(t: DirectionsTarget): boolean {
  return t.lat != null && t.lon != null;
}

/** Build the directions deep link for a provider. Prefers coordinates; falls
 * back to the URL-encoded text query. The origin is deliberately omitted so the
 * maps app routes from the user's current location. Callers must gate on
 * canRouteTo first (a target with neither coords nor query yields an
 * empty-destination URL). */
export function directionsUrl(provider: MapsProvider, t: DirectionsTarget): string {
  const coords = hasCoords(t) ? `${t.lat},${t.lon}` : '';
  const q = encodeURIComponent((t.query ?? '').trim());
  const useCoords = coords !== '';
  switch (provider) {
    case 'apple':
      // daddr accepts "lat,lon" or an address; dirflg=d requests driving.
      return `https://maps.apple.com/?daddr=${useCoords ? coords : q}&dirflg=d`;
    case 'google':
      // The official Maps URLs API: destination as "lat,lng" or an address.
      return `https://www.google.com/maps/dir/?api=1&destination=${useCoords ? coords : q}`;
    case 'waze':
      // Waze takes coordinates via ll= and a free-text search via q=.
      return useCoords
        ? `https://waze.com/ul?ll=${coords}&navigate=yes`
        : `https://waze.com/ul?q=${q}&navigate=yes`;
  }
}

/** True on a phone or tablet (Android, iOS or iPadOS). Ride links open the
 * service's app, and on a desktop browser Uber's link loses the destination
 * and Lyft's lyft:// scheme has nothing to open it, so they are offered on
 * mobile only. iPadOS 13+ and Chrome on large Android tablets
 * (developer.chrome.com/blog/desktop-mode) report a desktop Mac or Linux UA,
 * so either one with a multi-touch screen counts as mobile; the cost is that
 * a Linux laptop with a touch screen is treated as a tablet too. */
export function isMobileDevice(): boolean {
  // Some tests stub navigator without a userAgent.
  const ua = navigator.userAgent ?? '';
  return (
    /android|iphone|ipad|ipod/i.test(ua) ||
    (/Macintosh|X11; Linux/.test(ua) && navigator.maxTouchPoints > 1)
  );
}

/** The ride-hailing services a user can opt in to (Preferences > Features), in
 * menu order. The keys must match rideServiceKeys in internal/handlers/me.go.
 * Off by default: neither service offers a coverage check we can use, so a
 * link is only shown to someone who has said they use that service. */
export const RIDE_SERVICES: { value: RideService; label: string }[] = [
  { value: 'uber', label: 'Uber' },
  { value: 'lyft', label: 'Lyft' },
];

/** Build a ride-request link with the target as the drop-off and the pickup
 * left to the rider's current location. Both services need coordinates, so
 * this returns null without them. Formats:
 * - Uber: the universal link from Uber's "Migrating from the Widget" guide
 *   (developer.uber.com/docs/riders/ride-requests/tutorials/widget/migration-to-deep-links).
 *   It needs the /ul/ path: plain m.uber.com/?… opens the app on a phone but
 *   drops the parameters. Uber names the drop-off from its own map, so
 *   formatted_address is a hint it may ignore.
 * - Lyft: the lyft://ridetype link built by both of Lyft's official SDKs
 *   (github.com/lyft/lyft-iOS-sdk, lyft-android-sdk); id=lyft is the standard
 *   ride type. The SDKs' https://ride.lyft.com/u form is their in-app web
 *   booking page, and the app ignores its parameters. Lyft has no universal
 *   link that carries a destination, so this does nothing without the app,
 *   which an opted-in user is assumed to have.
 * Both forms were checked by hand on a phone, December 2026. */
export function rideUrl(service: RideService, t: DirectionsTarget): string | null {
  if (!hasCoords(t)) return null;
  const params = new URLSearchParams();
  switch (service) {
    case 'uber': {
      params.set('action', 'setPickup');
      params.set('pickup', 'my_location');
      params.set('dropoff[latitude]', String(t.lat));
      params.set('dropoff[longitude]', String(t.lon));
      const name = (t.query ?? '').trim();
      // Uber's guide says its iOS button shows no drop-off pin without a
      // nickname or formatted address, so send a placeholder when there's
      // no name rather than risk that for a hand-built link too.
      if (name) params.set('dropoff[formatted_address]', name);
      else params.set('dropoff[nickname]', 'Destination');
      return `https://m.uber.com/ul/?${params.toString()}`;
    }
    case 'lyft':
      // Unencoded brackets, as Lyft's Android SDK writes them and as tested.
      return `lyft://ridetype?id=lyft&destination[latitude]=${t.lat}&destination[longitude]=${t.lon}`;
  }
}
