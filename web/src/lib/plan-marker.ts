// Coloured per-type map markers + a labelled popover, shared by the trip map
// and the tracker convergence map (PRD §6.5 / §11). Each plan type gets its own
// colour and a glyph so a glance at the map distinguishes a hotel from a
// restaurant from an airport, rather than a field of identical dots.

import type { PlanType, TimeBlock } from '../api/types';
import { fmtFull, fmtViewer } from './time';
import { planTypeLabel } from './trip-format';

interface TypeStyle {
  /** Pin fill colour. */
  color: string;
  /** Inner SVG markup (a single 24×24 path, filled white) for the glyph. */
  glyph: string;
}

// Material-style single-path glyphs, drawn white inside the coloured teardrop.
const FLIGHT =
  '<path d="M21 16v-2l-8-5V3.5c0-.83-.67-1.5-1.5-1.5S10 2.67 10 3.5V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z"/>';
const TRAIN =
  '<path d="M12 2c-4 0-8 .5-8 4v9.5C4 17.43 5.57 19 7.5 19L6 20.5v.5h12v-.5L16.5 19c1.93 0 3.5-1.57 3.5-3.5V6c0-3.5-3.58-4-8-4zM7.5 17c-.83 0-1.5-.67-1.5-1.5S6.67 14 7.5 14s1.5.67 1.5 1.5S8.33 17 7.5 17zM11 10H6V6h5v4zm2 0V6h5v4h-5zm3.5 7c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5z"/>';
const HOTEL =
  '<path d="M7 13c1.66 0 3-1.34 3-3S8.66 7 7 7s-3 1.34-3 3 1.34 3 3 3zm12-6h-8v7H3V5H1v15h2v-3h18v3h2v-9c0-2.21-1.79-4-4-4z"/>';
const GROUND =
  '<path d="M18.92 6.01C18.72 5.42 18.16 5 17.5 5h-11c-.66 0-1.21.42-1.42 1.01L3 12v8c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1h12v1c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-8l-2.08-5.99zM6.5 16c-.83 0-1.5-.67-1.5-1.5S5.67 13 6.5 13s1.5.67 1.5 1.5S7.33 16 6.5 16zm11 0c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zM5 11l1.5-4.5h11L19 11H5z"/>';
// Vehicle hire: MUI's CarRental glyph (a car with a key fob), visually
// distinct from GROUND's plain car/van silhouette above.
const VEHICLE_HIRE =
  '<path d="M16.39 9H7.61c-.43 0-.81.28-.95.68l-1.66 5v6.81c0 .29.23.51.5.51h1c.28 0 .5-.22.5-.5V20h10v1.5c0 .28.22.5.5.5h1c.28 0 .5-.22.5-.5v-6.81l-1.66-5c-.14-.41-.52-.69-.95-.69m-8.61 9c-.68 0-1.22-.54-1.22-1.22s.54-1.22 1.22-1.22S9 16.11 9 16.78 8.46 18 7.78 18m8.44 0c-.67 0-1.22-.54-1.22-1.22s.54-1.22 1.22-1.22 1.22.54 1.22 1.22S16.9 18 16.22 18m-9.93-4 1.33-4h8.78l1.33 4zm4.54-11C10.41 1.83 9.3 1 8 1 6.34 1 5 2.34 5 4c0 1.65 1.34 3 3 3 1.3 0 2.41-.84 2.83-2H16v2h2V5h1V3zM8 5c-.55 0-1-.45-1-1s.45-1 1-1 1 .45 1 1-.45 1-1 1"/>';
// Parking: MUI's LocalParking glyph, the road-sign P.
const PARKING =
  '<path d="M13 3H6v18h4v-6h3c3.31 0 6-2.69 6-6s-2.69-6-6-6m.2 8H10V7h3.2c1.1 0 2 .9 2 2s-.9 2-2 2"/>';
const DINING =
  '<path d="M8.1 13.34l2.83-2.83L3.91 3.5c-1.56 1.56-1.56 4.09 0 5.66l4.19 4.18zm6.78-1.81c1.53.71 3.68.21 5.27-1.38 1.91-1.91 2.28-4.65.81-6.12-1.46-1.46-4.2-1.1-6.12.81-1.59 1.59-2.09 3.74-1.38 5.27L3.7 19.87l1.41 1.41L12 14.41l6.88 6.88 1.41-1.41L13.41 13l1.47-1.47z"/>';
const EXCURSION = '<path d="M14 6l-3.75 5 2.85 3.8-1.6 1.2C9.81 13.75 7 10 7 10l-6 8h22L14 6z"/>';
// A downward ice cream cone: a round scoop over a waffle cone tapering to a tip.
const ICE_CREAM =
  '<path d="M12 2C9.24 2 7 4.24 7 7c0 1.02.31 1.96.83 2.75L6 10l6 12 6-12-1.83.75c.52-.79.83-1.73.83-2.75 0-2.76-2.24-5-5-5z"/>';
// Meeting: group-of-people icon
const MEETING =
  '<path d="M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5c-1.66 0-3 1.34-3 3s1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5C6.34 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z"/>';
// Event: star/ticket icon
const EVENT =
  '<path d="M22 9V7h-2V5c0-1.1-.9-2-2-2H4c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2v-2h2v-2h-2v-2h2v-2h-2V9h2zm-4 10H4V5h14v14zm-6-9.5L10.5 13l-1.5-3.5L5 8l3.5-1.5L10.5 3 12 6.5 15.5 8z"/>';

const TYPE_STYLE: Record<PlanType, TypeStyle> = {
  flight: { color: '#1f5fa8', glyph: FLIGHT },
  train: { color: '#6d28d9', glyph: TRAIN },
  hotel: { color: '#b45309', glyph: HOTEL },
  ground: { color: '#0f766e', glyph: GROUND },
  vehicle_hire: { color: '#475569', glyph: VEHICLE_HIRE },
  parking: { color: '#1d4ed8', glyph: PARKING },
  dining: { color: '#be123c', glyph: DINING },
  excursion: { color: '#15803d', glyph: EXCURSION },
  ice_cream: { color: '#db2777', glyph: ICE_CREAM },
  meeting: { color: '#0369a1', glyph: MEETING },
  event: { color: '#7c3aed', glyph: EVENT },
};

const FALLBACK: TypeStyle = { color: '#6b7280', glyph: '<circle cx="12" cy="12" r="6"/>' };

function styleFor(type: PlanType): TypeStyle {
  return TYPE_STYLE[type] ?? FALLBACK;
}

/** The marker colour for a plan type (e.g. for a legend or leg line). */
export function planTypeColor(type: PlanType): string {
  return styleFor(type).color;
}

// The teardrop outline: a circular head (centre ≈ 12,12) tapering to a tip at
// (12,33). Shared by the pin body and the strokes layered over it.
const TEARDROP =
  'M12 0.5 C5.6 0.5 0.5 5.6 0.5 12 C0.5 20.5 12 33.5 12 33.5 C12 33.5 23.5 20.5 23.5 12 C23.5 5.6 18.4 0.5 12 0.5 Z';

/** A coloured teardrop map-pin element carrying the plan type's glyph. The pin
 * tip is at the bottom-centre, so place the marker with `anchor: 'bottom'`.
 *
 * The fill encodes the plan type; `ringColor` (when given) draws a ring around
 * the pin to encode whose trip it is (issue #13). A white halo underneath keeps
 * the pin legible against the map whatever the ring hue. With no ring colour
 * the pin falls back to a plain white outline. */
export function buildPinEl(type: PlanType, ringColor?: string | null): HTMLElement {
  const s = styleFor(type);
  const ring = ringColor ?? '#fff';
  const el = document.createElement('div');
  el.style.cursor = 'pointer';
  el.style.lineHeight = '0';
  // Ice cream gets its own cone-shaped marker rather than the generic teardrop:
  // the cone's tip is the anchor, so the point of the cone marks the location.
  if (type === 'ice_cream') {
    el.innerHTML = iceCreamConeSvg(s.color, ring);
    return el;
  }
  // Three layers: a white halo for map contrast, the type-coloured body with a
  // person-coloured ring, then the white type glyph centred in the head.
  el.innerHTML = `
    <svg width="26" height="36" viewBox="0 0 24 34" xmlns="http://www.w3.org/2000/svg"
         overflow="visible"
         style="filter: drop-shadow(0 1px 2px rgba(0,0,0,0.4))">
      <path d="${TEARDROP}" fill="none" stroke="#fff" stroke-width="4" stroke-linejoin="round"/>
      <path d="${TEARDROP}" fill="${s.color}" stroke="${ring}" stroke-width="2.5" stroke-linejoin="round"/>
      <g transform="translate(4.8,5) scale(0.6)" fill="#fff">${s.glyph}</g>
    </svg>`;
  return el;
}

// A cone-shaped pin for ice cream stops: a round scoop (the type colour, with a
// person-coloured ring) sitting on a waffle cone that tapers to a tip at the
// bottom-centre. Drawn in the same 24×34 space as the teardrop and placed with
// `anchor: 'bottom'`, so the cone's point lands exactly on the location. A white
// halo behind the whole shape keeps it legible against the map.
function iceCreamConeSvg(scoop: string, ring: string): string {
  const cone = 'M6 12.5 L18 12.5 L12 33.5 Z';
  return `
    <svg width="28" height="38" viewBox="0 0 24 34" xmlns="http://www.w3.org/2000/svg"
         overflow="visible"
         style="filter: drop-shadow(0 1px 2px rgba(0,0,0,0.4))">
      <g fill="#fff" stroke="#fff" stroke-width="3" stroke-linejoin="round" stroke-linecap="round">
        <path d="${cone}"/>
        <circle cx="12" cy="8.5" r="6.6"/>
      </g>
      <path d="${cone}" fill="#d99a52" stroke="${ring}" stroke-width="1" stroke-linejoin="round"/>
      <path d="M8 14 L13 22 M16 14 L11 22" stroke="#a9702c" stroke-width="0.8"
            fill="none" stroke-linecap="round" opacity="0.85"/>
      <circle cx="12" cy="8.5" r="6.6" fill="${scoop}" stroke="${ring}" stroke-width="1.4"/>
      <ellipse cx="9.6" cy="6.2" rx="2.1" ry="1.5" fill="#fff" opacity="0.45"/>
    </svg>`;
}

/** A labelled popover for a map marker: a coloured type glyph + the title, then
 * a Type / Location / Address / When field list. Built with textContent so
 * extracted strings can't inject markup. Pass `when` to render a When line
 * in the item's own zone, and a Your time line when the viewer's differs. */
export interface MarkerPerson {
  name: string;
  avatarUrl?: string;
}

export function buildMarkerPopup(opts: {
  title: string;
  type: PlanType;
  /** The place name (shown as a Location row when it adds to the title). */
  location?: string;
  /** The street address of the place (shown as its own row). */
  address?: string;
  /** The time to show, in its own zone, plus the viewer's when it differs. */
  when?: TimeBlock;
  /** Who added the plan (shown as text). */
  owner?: string;
  /** Who's on the plan (shown as small avatars). */
  passengers?: MarkerPerson[];
  /** An external page about the plan, e.g. a flight on Flightradar24, shown as
   * an ordinary link so a tap can hand off to the matching app. */
  link?: { href: string; label: string };
}): HTMLElement {
  const s = styleFor(opts.type);
  const root = document.createElement('div');
  root.style.font = '12px/1.5 system-ui,-apple-system,sans-serif';
  // Set a colour explicitly. MapLibre paints the popup on a white background
  // but sets no colour on its content, so anything left to inherit takes the
  // app's own text colour — which in dark mode is near-white, and vanished.
  // The rows below survived only because each sets its own grey; the heading
  // did not, so a dark-mode popup showed its type and address under a blank
  // space where the name should be. Inheriting here means a row added later
  // cannot reintroduce the same disappearing act.
  root.style.color = '#222';
  root.style.minWidth = '150px';

  const header = document.createElement('div');
  header.style.display = 'flex';
  header.style.alignItems = 'center';
  header.style.gap = '6px';
  header.style.marginBottom = '4px';
  const icon = document.createElement('span');
  icon.style.lineHeight = '0';
  icon.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="${s.color}">${s.glyph}</svg>`;
  header.append(icon);
  const title = document.createElement('span');
  title.style.fontWeight = '600';
  title.textContent = opts.title;
  header.append(title);
  root.append(header);

  const when = opts.when ? fmtFull(opts.when) : '';
  const yours = opts.when ? (fmtViewer(opts.when) ?? '') : '';
  // The place name, shown only when it adds something over the title.
  const location = opts.location && opts.location !== opts.title ? opts.location : '';
  // The street address, shown when it isn't already covered by the title or the
  // Location row above it.
  const address =
    opts.address && opts.address !== opts.title && opts.address !== location ? opts.address : '';
  const rows: [string, string][] = [
    ['Type', planTypeLabel(opts.type)],
    ['Location', location],
    ['Address', address],
    ['When', when],
    ['Your time', yours],
    ['Added by', opts.owner ?? ''],
  ];
  const grid = document.createElement('div');
  grid.style.display = 'grid';
  grid.style.gridTemplateColumns = 'auto 1fr';
  grid.style.columnGap = '8px';
  grid.style.rowGap = '2px';
  for (const [label, value] of rows) {
    if (!value) continue;
    const k = document.createElement('div');
    k.style.color = '#888';
    k.textContent = label;
    const v = document.createElement('div');
    v.style.color = '#222';
    v.textContent = value;
    grid.append(k, v);
  }
  root.append(grid);

  // Passengers as a row of small avatars (gravatar image, or initials).
  if (opts.passengers && opts.passengers.length > 0) {
    const paxRow = document.createElement('div');
    paxRow.style.display = 'flex';
    paxRow.style.alignItems = 'center';
    paxRow.style.gap = '4px';
    paxRow.style.marginTop = '6px';
    const label = document.createElement('span');
    label.style.color = '#888';
    label.textContent = 'On board';
    paxRow.append(label);
    for (const p of opts.passengers) {
      paxRow.append(avatarEl(p));
    }
    root.append(paxRow);
  }

  if (opts.link) {
    const a = document.createElement('a');
    a.href = opts.link.href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = opts.link.label;
    // MUI's OpenInNew glyph, as the app's other external links carry.
    a.insertAdjacentHTML(
      'beforeend',
      '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
        '<path d="M19 19H5V5h7V3H5c-1.11 0-2 .9-2 2v14c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2v-7h-2zM14 3v2h3.59l-9.83 9.83 1.41 1.41L19 6.41V10h2V3z"/></svg>',
    );
    a.style.display = 'inline-flex';
    a.style.alignItems = 'center';
    a.style.gap = '2px';
    a.style.marginTop = '6px';
    a.style.color = '#1565c0';
    root.append(a);
  }
  return root;
}

/** A 20px round avatar: the gravatar image when available, else an initial. */
function avatarEl(person: MarkerPerson): HTMLElement {
  const initial = (person.name.trim()[0] ?? '?').toUpperCase();
  if (person.avatarUrl) {
    const img = document.createElement('img');
    img.src = person.avatarUrl;
    img.alt = person.name;
    img.title = person.name;
    img.width = 20;
    img.height = 20;
    img.style.borderRadius = '50%';
    img.style.display = 'block';
    return img;
  }
  const el = document.createElement('span');
  el.title = person.name;
  el.textContent = initial;
  el.style.cssText =
    'display:inline-flex;align-items:center;justify-content:center;width:20px;height:20px;' +
    'border-radius:50%;background:#bbb;color:#fff;font-size:11px;font-weight:600;flex:none';
  return el;
}
