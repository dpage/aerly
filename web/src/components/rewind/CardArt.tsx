import { forwardRef, type ReactNode } from 'react';

import { countryName } from '../../lib/travel/countries';
import type { Headline } from '../../lib/travel/figures';
import type { CardKind, Rewind } from '../../lib/travel/rewind';
import { project, type CountryShape } from '../../lib/travel/world-map';
import { formatCount, formatKm, formatMiles, plural } from '../travel/format';
import { fitSize, truncate, wrap } from './svg-text';
import {
  cardText,
  cityDetail,
  compareLabels,
  earthLaps,
  moonShare,
  throughText,
  type CardText,
} from './text';

/** Each card is one self-contained SVG: no stylesheet, no web font and no
 * image from elsewhere, so the picture that is shared is exactly the card on
 * screen, and drawing it to a canvas breaks no cross-origin rule. */

export const CARD_WIDTH = 360;
export const CARD_HEIGHT = 640;
const MARGIN = 28;
const INNER = CARD_WIDTH - 2 * MARGIN;
const MID = CARD_WIDTH / 2;
const FONT = "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";

/** Background, top and bottom, and the colour that picks out the figures. All
 * carry white text at 4.5:1 or better. */
const COLOURS: Record<CardKind, { top: string; bottom: string; accent: string }> = {
  distance: { top: '#0b2545', bottom: '#1f5fa8', accent: '#fbbf24' },
  compare: { top: '#1e1b4b', bottom: '#4338ca', accent: '#7dd3fc' },
  cities: { top: '#431407', bottom: '#9a3412', accent: '#fde68a' },
  map: { top: '#042f2e', bottom: '#0f766e', accent: '#fbbf24' },
  summary: { top: '#0d1117', bottom: '#24476e', accent: '#60a5fa' },
  allTime: { top: '#2e1065', bottom: '#7e22ce', accent: '#f9a8d4' },
};

interface LineProps {
  x?: number;
  y: number;
  size: number;
  weight?: number;
  anchor?: 'start' | 'middle' | 'end';
  fill?: string;
  opacity?: number;
  children: string;
}

function Line({
  x = MARGIN,
  y,
  size,
  weight = 400,
  anchor = 'start',
  fill = '#fff',
  opacity,
  children,
}: LineProps) {
  return (
    <text
      x={x}
      y={y}
      fontSize={size}
      fontWeight={weight}
      textAnchor={anchor}
      fill={fill}
      opacity={opacity}
    >
      {children}
    </text>
  );
}

function Remark({ y, children }: { y: number; children?: string }) {
  if (!children) return null;
  return (
    <>
      {wrap(children, 18, INNER).map((l, i) => (
        <Line key={i} x={MID} y={y + i * 25} size={18} weight={600} anchor="middle">
          {l}
        </Line>
      ))}
    </>
  );
}

/** A distance in miles, large, with kilometres under it. */
function Distance({ miles, y, accent }: { miles: number; y: number; accent: string }) {
  const text = formatMiles(miles);
  return (
    <>
      <Line
        x={MID}
        y={y}
        size={fitSize(text, 48, 24, INNER)}
        weight={800}
        anchor="middle"
        fill={accent}
      >
        {text}
      </Line>
      <Line x={MID} y={y + 30} size={18} anchor="middle" opacity={0.85}>
        {formatKm(miles)}
      </Line>
    </>
  );
}

// A pie slice from twelve o'clock, clockwise, for a share between 0 and 1.
function slice(cx: number, cy: number, r: number, share: number): string {
  const a = 2 * Math.PI * share;
  const x = cx + r * Math.sin(a);
  const y = cy - r * Math.cos(a);
  return `M${cx} ${cy}V${cy - r}A${r} ${r} 0 ${share > 0.5 ? 1 : 0} 1 ${x} ${y}Z`;
}

const MAX_GLOBES = 15;

/** A globe per lap of the Earth, the last one filled only as far as it goes. */
function Globes({ laps, accent }: { laps: number; accent: string }) {
  const n = Math.min(MAX_GLOBES, Math.max(1, Math.ceil(laps)));
  const cols = n <= 3 ? n : n <= 4 ? 2 : n <= 9 ? 3 : 5;
  const rows = Math.ceil(n / cols);
  const step = Math.min(INNER / cols, 230 / rows);
  const r = step * 0.42;
  const top = 370 - (rows * step) / 2;
  return (
    <>
      {Array.from({ length: n }, (_, i) => {
        const row = Math.floor(i / cols);
        const inRow = Math.min(cols, n - row * cols);
        const cx = MID + ((i % cols) - (inRow - 1) / 2) * step;
        const cy = top + (row + 0.5) * step;
        const share = Math.min(1, laps - i);
        return (
          <g key={i}>
            <circle cx={cx} cy={cy} r={r} fill="#fff" fillOpacity={0.12} />
            {share >= 1 ? (
              <circle cx={cx} cy={cy} r={r} fill={accent} />
            ) : (
              <path d={slice(cx, cy, r, share)} fill={accent} />
            )}
            <g fill="none" stroke="#fff" strokeOpacity={0.55} strokeWidth={Math.max(1, r / 45)}>
              <circle cx={cx} cy={cy} r={r} />
              <ellipse cx={cx} cy={cy} rx={r * 0.45} ry={r} />
              <path d={`M${cx - r} ${cy}h${2 * r}`} />
              <path d={`M${cx - r * 0.87} ${cy - r / 2}h${r * 1.74}`} />
              <path d={`M${cx - r * 0.87} ${cy + r / 2}h${r * 1.74}`} />
            </g>
          </g>
        );
      })}
    </>
  );
}

interface BodyProps {
  rewind: Rewind;
  text: CardText;
  accent: string;
  /** The country outlines; null when they could not be fetched. */
  shapes: CountryShape[] | null;
}

function DistanceBody({ rewind, text, accent }: BodyProps) {
  const { miles } = rewind.headline;
  return (
    <>
      <Distance miles={miles} y={190} accent={accent} />
      <Globes laps={earthLaps(miles)} accent={accent} />
      <Remark y={535}>{text.remark}</Remark>
    </>
  );
}

const COMPARED: {
  key: 'trips' | 'days' | 'miles';
  label: string;
  format: (n: number) => string;
}[] = [
  { key: 'trips', label: 'Trips', format: formatCount },
  { key: 'days', label: 'Days away', format: formatCount },
  { key: 'miles', label: 'Distance', format: (n) => `${formatMiles(n)} · ${formatKm(n)}` },
];

function CompareBody({ rewind, accent }: BodyProps) {
  const previous = rewind.previous as Headline;
  const labels = compareLabels(rewind);
  const sides = [
    { label: labels.now, h: rewind.headline, fill: accent },
    { label: labels.before, h: previous, fill: '#a5b4fc' },
  ];
  return (
    <>
      {sides.map(({ label, fill }, i) => (
        <g key={label}>
          <rect x={MARGIN + i * 155} y={212} width={14} height={14} rx={4} fill={fill} />
          <Line x={MARGIN + 20 + i * 155} y={224} size={14} weight={600}>
            {label}
          </Line>
        </g>
      ))}
      {COMPARED.map(({ key, label, format }, row) => {
        const y = 268 + row * 108;
        const most = Math.max(...sides.map((s) => s.h[key]), 1);
        return (
          <g key={key}>
            <Line y={y} size={15} opacity={0.85}>
              {label}
            </Line>
            {sides.map(({ h, fill }, i) => (
              <g key={i}>
                <rect
                  x={MARGIN}
                  y={y + 10 + i * 36}
                  width={INNER}
                  height={30}
                  rx={8}
                  fill="#fff"
                  fillOpacity={0.08}
                />
                <rect
                  x={MARGIN}
                  y={y + 10 + i * 36}
                  width={Math.max(6, (h[key] / most) * INNER)}
                  height={6}
                  rx={3}
                  fill={fill}
                />
                <Line x={MARGIN + 8} y={y + 34 + i * 36} size={16} weight={700}>
                  {format(h[key])}
                </Line>
              </g>
            ))}
          </g>
        );
      })}
    </>
  );
}

function CitiesBody({ rewind, accent }: BodyProps) {
  return (
    <>
      {rewind.topCities.map((c, i) => {
        const y = 178 + i * 82;
        const width = INNER - 62;
        const size = fitSize(c.name, 22, 16, width);
        return (
          <g key={c.key}>
            <rect
              x={MARGIN}
              y={y}
              width={INNER}
              height={72}
              rx={14}
              fill="#fff"
              fillOpacity={i === 0 ? 0.2 : 0.1}
            />
            <Line x={MARGIN + 27} y={y + 46} size={28} weight={800} anchor="middle" fill={accent}>
              {String(i + 1)}
            </Line>
            <Line x={MARGIN + 52} y={y + 31} size={size} weight={700}>
              {truncate(c.name, size, width)}
            </Line>
            <Line x={MARGIN + 52} y={y + 54} size={13} opacity={0.9}>
              {truncate(`${countryName(c.countryCode)} · ${cityDetail(c)}`, 13, width)}
            </Line>
          </g>
        );
      })}
    </>
  );
}

const MAP_X = 12;
/** How wide the world is drawn; the outlines must be made for this width. */
export const MAP_WIDTH = CARD_WIDTH - 2 * MAP_X;

/** The world in the outlines the travel history map shades, as plain shapes
 * rather than map tiles. Antarctica is left off unless it was visited. */
function WorldMap({
  rewind,
  accent,
  shapes,
}: {
  rewind: Rewind;
  accent: string;
  shapes: CountryShape[];
}) {
  const { countries, pins } = rewind.map;
  const south = countries.includes('aq') || pins.some((p) => p.lat < -58) ? -90 : -58;
  const top = project(0, 84)[1] * MAP_WIDTH;
  const height = project(0, south)[1] * MAP_WIDTH - top;
  const visited = new Set(countries);
  return (
    // A nested svg clips its content, so nothing spills past the panel.
    <svg
      x={MAP_X}
      y={150}
      width={MAP_WIDTH}
      height={height}
      viewBox={`0 ${top} ${MAP_WIDTH} ${height}`}
      data-testid="rewind-map"
    >
      <rect x={0} y={top} width={MAP_WIDTH} height={height} rx={12} fill="#021c1b" />
      {shapes
        .filter((s) => south === -90 || s.iso !== 'aq')
        .map((s, i) => (
          <path
            key={i}
            d={s.d}
            fill={visited.has(s.iso) ? accent : '#2f6f69'}
            stroke="#021c1b"
            strokeWidth={0.4}
            data-visited={visited.has(s.iso) || undefined}
          />
        ))}
      {pins.map((p) => {
        const [x, y] = project(p.lon, p.lat);
        return (
          <circle
            key={p.key}
            cx={x * MAP_WIDTH}
            cy={y * MAP_WIDTH}
            r={2.6}
            fill="#dc2626"
            stroke="#fff"
            strokeWidth={0.9}
          />
        );
      })}
    </svg>
  );
}

function MapBody({ rewind, accent, shapes }: BodyProps) {
  const { countries, cities } = rewind.headline;
  const counts: [number, string][] = [
    [countries, countries === 1 ? 'country' : 'countries'],
    [cities, cities === 1 ? 'city' : 'cities'],
  ];
  // Without the outlines there is nothing to place the pins on, so the counts
  // and names stand alone.
  const y = shapes ? 385 : 240;
  const names = rewind.countries.map((c) => c.name).join(', ');
  return (
    <>
      {shapes && <WorldMap rewind={rewind} accent={accent} shapes={shapes} />}
      {counts.map(([n, label], i) => (
        <g key={i}>
          <Line
            x={MID + (i === 0 ? -78 : 78)}
            y={y}
            size={44}
            weight={800}
            anchor="middle"
            fill={accent}
          >
            {formatCount(n)}
          </Line>
          <Line x={MID + (i === 0 ? -78 : 78)} y={y + 24} size={16} anchor="middle">
            {label}
          </Line>
        </g>
      ))}
      {wrap(names, 15, INNER, 5).map((l, i) => (
        <Line key={i} x={MID} y={y + 66 + i * 22} size={15} anchor="middle" opacity={0.9}>
          {l}
        </Line>
      ))}
    </>
  );
}

function SummaryBody({ rewind, accent }: BodyProps) {
  const h = rewind.headline;
  const month = rewind.busiestMonth;
  const tiles: [string, string][] = [
    [formatCount(h.trips), h.trips === 1 ? 'Trip' : 'Trips'],
    [formatCount(h.countries), h.countries === 1 ? 'Country' : 'Countries'],
    [formatCount(h.cities), h.cities === 1 ? 'City' : 'Cities'],
    [formatCount(h.days), h.days === 1 ? 'Day away' : 'Days away'],
    [formatCount(h.nights), h.nights === 1 ? 'Night away' : 'Nights away'],
    [month?.name ?? 'None', month ? `Busiest: ${plural(month.days, 'day')}` : 'Busiest month'],
  ];
  const width = (INNER - 12) / 2;
  return (
    <>
      {tiles.map(([value, label], i) => {
        const x = MARGIN + (i % 2) * (width + 12);
        const y = 140 + Math.floor(i / 2) * 102;
        return (
          <g key={i}>
            <rect x={x} y={y} width={width} height={90} rx={14} fill="#fff" fillOpacity={0.1} />
            <Line
              x={x + 14}
              y={y + 46}
              size={fitSize(value, 34, 18, width - 28)}
              weight={800}
              fill={accent}
            >
              {value}
            </Line>
            <Line x={x + 14} y={y + 72} size={14}>
              {label}
            </Line>
          </g>
        );
      })}
      <Distance miles={h.miles} y={506} accent="#fff" />
    </>
  );
}

function AllTimeBody({ rewind, text, accent }: BodyProps) {
  const h = (rewind.allTime as NonNullable<Rewind['allTime']>).headline;
  const rows: [string, number][] = [
    ['Trips', h.trips],
    ['Countries', h.countries],
    ['Cities', h.cities],
    ['Days away', h.days],
  ];
  const share = Math.min(1, moonShare(h.miles));
  const [from, to] = [MARGIN + 34, CARD_WIDTH - MARGIN - 24];
  const at = from + share * (to - from);
  return (
    <>
      {rows.map(([label, n], i) => {
        const y = 176 + i * 42;
        return (
          <g key={label}>
            <Line y={y} size={17}>
              {label}
            </Line>
            <Line x={CARD_WIDTH - MARGIN} y={y} size={22} weight={800} anchor="end" fill={accent}>
              {formatCount(n)}
            </Line>
            <rect x={MARGIN} y={y + 13} width={INNER} height={1} fill="#fff" fillOpacity={0.25} />
          </g>
        );
      })}
      {text.remark && (
        <>
          <Distance miles={h.miles} y={382} accent={accent} />
          <g data-testid="moon-line">
            <path
              d={`M${from} 465H${to}`}
              stroke="#fff"
              strokeOpacity={0.4}
              strokeWidth={3}
              strokeDasharray="2 7"
              strokeLinecap="round"
            />
            <path d={`M${from} 465H${at}`} stroke={accent} strokeWidth={4} strokeLinecap="round" />
            <circle cx={from - 12} cy={465} r={20} fill="#60a5fa" stroke="#fff" strokeWidth={1.5} />
            <circle cx={to + 8} cy={465} r={12} fill="#e5e7eb" />
            <circle cx={to + 5} cy={462} r={2.6} fill="#9ca3af" />
            <circle cx={to + 11} cy={469} r={2} fill="#9ca3af" />
            <circle cx={at} cy={465} r={6} fill="#fff" />
          </g>
          <Remark y={530}>{text.remark}</Remark>
        </>
      )}
    </>
  );
}

const BODIES: Record<CardKind, (props: BodyProps) => ReactNode> = {
  distance: DistanceBody,
  compare: CompareBody,
  cities: CitiesBody,
  map: MapBody,
  summary: SummaryBody,
  allTime: AllTimeBody,
};

interface Props {
  kind: CardKind;
  rewind: Rewind;
  shapes: CountryShape[] | null;
}

/** One Rewind card. It is hidden from screen readers, which get the same
 * content as text from the deck. */
const CardArt = forwardRef<SVGSVGElement, Props>(function CardArt({ kind, rewind, shapes }, ref) {
  const { top, bottom, accent } = COLOURS[kind];
  const text = cardText(kind, rewind);
  const Body = BODIES[kind];
  const footer =
    kind === 'allTime'
      ? throughText((rewind.allTime as NonNullable<Rewind['allTime']>).through)
      : rewind.partial
        ? throughText(rewind.through)
        : null;
  return (
    <svg
      ref={ref}
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${CARD_WIDTH} ${CARD_HEIGHT}`}
      width="100%"
      height="100%"
      fontFamily={FONT}
      aria-hidden="true"
      data-testid={`rewind-card-${kind}`}
    >
      <defs>
        <linearGradient id="rewind-background" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={top} />
          <stop offset="1" stopColor={bottom} />
        </linearGradient>
      </defs>
      <rect width={CARD_WIDTH} height={CARD_HEIGHT} fill="url(#rewind-background)" />
      <Line y={44} size={14} weight={700}>
        Aerly Rewind
      </Line>
      <Line x={CARD_WIDTH - MARGIN} y={44} size={14} weight={700} anchor="end" fill={accent}>
        {kind === 'allTime' ? 'All time' : String(rewind.year)}
      </Line>
      {wrap(text.title, 24, INNER, 3).map((l, i) => (
        <Line key={i} y={92 + i * 31} size={24} weight={700}>
          {l}
        </Line>
      ))}
      <Body rewind={rewind} text={text} accent={accent} shapes={shapes} />
      {footer && (
        <Line x={MID} y={616} size={13} anchor="middle" opacity={0.85}>
          {footer}
        </Line>
      )}
    </svg>
  );
});

export default CardArt;
