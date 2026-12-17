import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Box,
  Button,
  IconButton,
  LinearProgress,
  Stack,
  Tooltip,
  Typography,
  useTheme,
} from '@mui/material';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';

import { api } from '../api/client';
import { useStore } from '../state/store';
import type { Plan, PlanType, Trip } from '../api/types';
import { userName } from '../lib/format';
import { personColor } from '../lib/person-color';
import { fmtTime } from '../lib/time';
import {
  bandEdgeLabels,
  buildTimeline,
  endBlockOf,
  planTypeLabel,
  startBlockOf,
} from '../lib/trip-format';
import PlanTypeIcon from './PlanTypeIcon';

/** Month calendar of trips: each trip is one bar spanning its days, and each of
 * its plans sits as an entry on the local day it happens (the same day the
 * trip's timeline files it under). The list payload carries no plans, so the
 * plans of the trips on screen are fetched on demand and kept while mounted,
 * fetched again for a trip when a live update says it changed. */
export default function TripCalendar({
  trips,
  byOwner = false,
}: {
  trips: Trip[];
  byOwner?: boolean; // colour by trip owner rather than by trip, and name them
}) {
  const theme = useTheme();
  const users = useStore((s) => s.users);
  const navigate = useNavigate();
  const location = useLocation();
  const [month, setMonthState] = useState(lastMonth);
  const setMonth = (m: string) => {
    lastMonth = m;
    setMonthState(m);
  };

  const weeks = useMemo(() => monthWeeks(month), [month]);
  const gridStart = weeks[0][0];
  const gridEnd = weeks[weeks.length - 1][6];

  const ranges = useMemo(() => {
    const out: Array<{ trip: Trip; start: string; end: string; lo: string; hi: string }> = [];
    for (const trip of trips) {
      const r = tripDays(trip);
      if (r) out.push({ trip, ...r, ...planBounds(trip, r) });
    }
    return out;
  }, [trips]);
  const undated = trips.length - ranges.length;
  // A trip is on screen if its plans could be: its bar's days widened by the
  // span of its plans, since a plan can fall outside the trip's explicit dates.
  const visible = useMemo(
    () => ranges.filter((r) => r.lo <= gridEnd && r.hi >= gridStart),
    [ranges, gridStart, gridEnd],
  );

  // Plans per trip id, fetched for the trips on screen, with the trip's live
  // revision they were fetched at; plans is null if the first fetch failed. A live
  // trip or plan event bumps the revision, so that trip alone is fetched again,
  // its old plans staying on screen until the new ones arrive.
  const revisions = useStore((s) => s.tripRevisions);
  const [plans, setPlans] = useState<Map<number, Fetched>>(() => new Map());
  // Revision being fetched per trip id. Not state, and nothing cancels a fetch:
  // the effect reruns whenever the trips change identity, which mustn't throw
  // away a batch in flight and request the same trips again.
  const inFlight = useRef(new Map<number, number>());
  useEffect(() => {
    for (const { trip } of visible) {
      const id = trip.id;
      const rev = revisions[id] ?? 0;
      if (plans.get(id)?.rev === rev || inFlight.current.get(id) === rev) continue;
      inFlight.current.set(id, rev);
      void api
        .getTrip(id)
        .then((t) => t.plans ?? [])
        .catch(() => null)
        .then((p) => {
          if (inFlight.current.get(id) === rev) inFlight.current.delete(id);
          setPlans((cur) => {
            // A slower response for an older revision mustn't overwrite a newer one.
            if ((cur.get(id)?.rev ?? -1) > rev) return cur;
            // A failed refetch keeps the plans already on screen; only a trip
            // with none loaded shows as failed.
            return new Map(cur).set(id, { rev, plans: p ?? cur.get(id)?.plans ?? null });
          });
        });
    }
  }, [visible, plans, revisions]);
  const loading = visible.some((r) => plans.get(r.trip.id)?.rev !== (revisions[r.trip.id] ?? 0));
  const failed = visible.filter((r) => plans.get(r.trip.id)?.plans === null).length;

  const ownerId = (trip: Trip) => trip.members.find((m) => m.role === 'owner')?.user_id;
  const colorOf = (trip: Trip) =>
    personColor(byOwner ? ownerId(trip) : trip.id) ?? theme.palette.primary.main;
  const tooltipOf = (trip: Trip) => {
    const owner = byOwner ? users.find((u) => u.id === ownerId(trip)) : undefined;
    return owner ? `${trip.name} (${userName(owner)})` : trip.name;
  };

  // Plan entries keyed by local day.
  const entriesByDay = useMemo(() => {
    const map = new Map<string, Entry[]>();
    for (const { trip } of visible) {
      for (const day of buildTimeline(plans.get(trip.id)?.plans ?? [])) {
        for (const { part, plan, edge } of day.parts) {
          const block =
            edge === 'last' ? (endBlockOf(part) ?? startBlockOf(part)) : startBlockOf(part);
          const edgeLabel = edge
            ? bandEdgeLabels(part.type)?.[edge === 'first' ? 0 : 1]
            : undefined;
          const title = plan.title || planTypeLabel(part.type);
          const list = map.get(day.dayKey) ?? [];
          list.push({
            key: `${part.id}-${edge ?? ''}`,
            trip,
            type: part.type,
            time: fmtTime(block),
            title: edgeLabel ? `${edgeLabel}: ${title}` : title,
          });
          map.set(day.dayKey, list);
        }
      }
    }
    return map;
  }, [visible, plans]);

  const open = (tripId: number) =>
    navigate(`/trips/${tripId}`, { state: { from: location.pathname } });

  const today = toKey(new Date(), true);
  const monthIdx = Number(month.slice(5, 7));

  return (
    <Box>
      <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 1 }}>
        <Typography variant="h6" sx={{ flexGrow: 1 }}>
          {fmtMonth(month)}
        </Typography>
        <Button size="small" onClick={() => setMonth(today.slice(0, 7))}>
          Today
        </Button>
        <Tooltip title="Previous month">
          <IconButton
            size="small"
            aria-label="Previous month"
            onClick={() => setMonth(addMonths(month, -1))}
          >
            <ChevronLeftIcon />
          </IconButton>
        </Tooltip>
        <Tooltip title="Next month">
          <IconButton
            size="small"
            aria-label="Next month"
            onClick={() => setMonth(addMonths(month, 1))}
          >
            <ChevronRightIcon />
          </IconButton>
        </Tooltip>
      </Stack>
      <Box sx={{ height: 4, mb: 0.5 }}>{loading && <LinearProgress />}</Box>

      <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden' }}>
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))' }}>
          {weeks[0].map((d) => (
            <Typography
              key={d}
              variant="caption"
              color="text.secondary"
              sx={{ textAlign: 'center', py: 0.5, borderBottom: 1, borderColor: 'divider' }}
            >
              {fmtWeekday(d)}
            </Typography>
          ))}
        </Box>
        {weeks.map((week, wi) => {
          const lanes = layoutWeek(week, visible);
          return (
            <Box
              key={week[0]}
              sx={{
                display: 'grid',
                gridTemplateColumns: 'repeat(7, minmax(0, 1fr))',
                gridTemplateRows: `auto ${'22px '.repeat(lanes.length)}1fr`, // CSS rejects repeat(0, …)
                rowGap: '2px',
                minHeight: 96,
                borderTop: wi === 0 ? 0 : 1,
                borderColor: 'divider',
              }}
            >
              {week.map((d, i) => (
                <Box
                  key={`bg-${d}`}
                  sx={{
                    gridColumn: i + 1,
                    gridRow: '1 / -1',
                    borderLeft: i === 0 ? 0 : 1,
                    borderColor: 'divider',
                    bgcolor: Number(d.slice(5, 7)) === monthIdx ? undefined : 'action.hover',
                  }}
                />
              ))}
              {week.map((d, i) => (
                <Box key={`n-${d}`} sx={{ gridColumn: i + 1, gridRow: 1, px: 0.5, pt: 0.25 }}>
                  <Typography
                    variant="caption"
                    sx={{
                      display: 'inline-block',
                      minWidth: 20,
                      textAlign: 'center',
                      borderRadius: 10,
                      fontWeight: d === today ? 700 : 400,
                      color: d === today ? 'primary.contrastText' : 'text.secondary',
                      bgcolor: d === today ? 'primary.main' : undefined,
                    }}
                  >
                    {Number(d.slice(8, 10))}
                  </Typography>
                </Box>
              ))}
              {lanes.flatMap((lane, li) =>
                lane.map((seg) => (
                  <Tooltip key={`t-${seg.trip.id}`} title={tooltipOf(seg.trip)}>
                    <Box
                      role="button"
                      tabIndex={0}
                      onClick={() => open(seg.trip.id)}
                      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && open(seg.trip.id)}
                      sx={{
                        gridColumn: `${seg.from + 1} / ${seg.to + 2}`,
                        gridRow: li + 2,
                        mx: 0.25,
                        px: 0.75,
                        zIndex: 1,
                        cursor: 'pointer',
                        color: theme.palette.getContrastText(colorOf(seg.trip)),
                        bgcolor: colorOf(seg.trip),
                        borderTopLeftRadius: seg.startsHere ? 6 : 0,
                        borderBottomLeftRadius: seg.startsHere ? 6 : 0,
                        borderTopRightRadius: seg.endsHere ? 6 : 0,
                        borderBottomRightRadius: seg.endsHere ? 6 : 0,
                        fontSize: 12,
                        lineHeight: '22px',
                        fontWeight: 600,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {seg.trip.name}
                    </Box>
                  </Tooltip>
                )),
              )}
              {week.map((d, i) => (
                <Stack
                  key={`p-${d}`}
                  spacing={0.25}
                  sx={{
                    gridColumn: i + 1,
                    gridRow: lanes.length + 2,
                    px: 0.25,
                    pb: 0.5,
                    minWidth: 0,
                    zIndex: 1,
                  }}
                >
                  {(entriesByDay.get(d) ?? []).map((e) => (
                    <Tooltip key={e.key} title={`${e.time} ${e.title}`.trim()}>
                      <Stack
                        direction="row"
                        alignItems="center"
                        spacing={0.25}
                        role="button"
                        tabIndex={0}
                        onClick={() => open(e.trip.id)}
                        onKeyDown={(ev) =>
                          (ev.key === 'Enter' || ev.key === ' ') && open(e.trip.id)
                        }
                        sx={{
                          justifyContent: { xs: 'center', sm: 'flex-start' },
                          cursor: 'pointer',
                          borderRadius: 0.5,
                          px: 0.25,
                          minWidth: 0,
                          '@media (hover: hover)': { '&:hover': { bgcolor: 'action.selected' } },
                        }}
                      >
                        <PlanTypeIcon
                          type={e.type}
                          sx={{ fontSize: 14, flex: 'none', color: colorOf(e.trip) }}
                        />
                        <Typography
                          variant="caption"
                          noWrap
                          sx={{
                            display: { xs: 'none', sm: 'block' },
                            fontSize: 11,
                            lineHeight: 1.5,
                          }}
                        >
                          {e.time && (
                            <Box component="span" sx={{ color: 'text.secondary', mr: 0.5 }}>
                              {e.time}
                            </Box>
                          )}
                          {e.title}
                        </Typography>
                      </Stack>
                    </Tooltip>
                  ))}
                </Stack>
              ))}
            </Box>
          );
        })}
      </Box>
      {failed > 0 && (
        <Typography variant="caption" color="error" sx={{ display: 'block', mt: 1 }}>
          Couldn&apos;t load plans for {failed === 1 ? '1 trip' : `${failed} trips`}.
        </Typography>
      )}
      {undated > 0 && (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
          {undated === 1 ? '1 trip has' : `${undated} trips have`} no dates yet, so{' '}
          {undated === 1 ? "it isn't" : "they aren't"} on the calendar.
        </Typography>
      )}
    </Box>
  );
}

/** A trip's plans as fetched at one live revision of it; null if the fetch failed. */
interface Fetched {
  rev: number;
  plans: Plan[] | null;
}

interface Entry {
  key: string;
  trip: Trip;
  type: PlanType;
  time: string;
  title: string;
}

// The month last shown (YYYY-MM), so opening a trip and coming back returns to
// the same month rather than jumping back to today's.
let lastMonth = toKey(new Date(), true).slice(0, 7);

/** A trip's first and last day (YYYY-MM-DD): its explicit dates, else the span
 * inferred from its plans. Null for a trip with no dates at all. */
function tripDays(trip: Trip): { start: string; end: string } | null {
  const s = trip.starts_on ?? trip.effective_start;
  const e = trip.ends_on ?? trip.effective_end;
  const start = s ?? e;
  const end = e ?? s;
  if (!start || !end) return null;
  return start <= end ? { start, end } : { start: end, end: start };
}

/** The days a trip's plans can fall on: its bar's days widened by the span of
 * its plans (effective_start/effective_end from the list payload). */
function planBounds(trip: Trip, bar: { start: string; end: string }): { lo: string; hi: string } {
  const lo = [bar.start, trip.effective_start, trip.effective_end].filter(Boolean) as string[];
  const hi = [bar.end, trip.effective_start, trip.effective_end].filter(Boolean) as string[];
  return { lo: lo.reduce((a, b) => (b < a ? b : a)), hi: hi.reduce((a, b) => (b > a ? b : a)) };
}

/** The weeks (Monday first) covering the month, each as seven YYYY-MM-DD keys. */
function monthWeeks(month: string): string[][] {
  const [y, m] = month.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1));
  const last = new Date(Date.UTC(y, m, 0));
  const cur = new Date(first);
  cur.setUTCDate(cur.getUTCDate() - ((first.getUTCDay() + 6) % 7));
  const weeks: string[][] = [];
  while (cur <= last) {
    const week: string[] = [];
    for (let i = 0; i < 7; i++) {
      week.push(toKey(cur));
      cur.setUTCDate(cur.getUTCDate() + 1);
    }
    weeks.push(week);
  }
  return weeks;
}

interface Segment {
  trip: Trip;
  from: number;
  to: number;
  startsHere: boolean;
  endsHere: boolean;
}

/** Clip the trips to one week and stack them into lanes so overlapping trips
 * don't collide: earlier (then longer) trips take the upper lanes. */
function layoutWeek(
  week: string[],
  ranges: Array<{ trip: Trip; start: string; end: string }>,
): Segment[][] {
  const segs: Segment[] = [];
  for (const r of ranges) {
    if (r.end < week[0] || r.start > week[6]) continue;
    const from = r.start < week[0] ? 0 : week.indexOf(r.start);
    const to = r.end > week[6] ? 6 : week.indexOf(r.end);
    segs.push({
      trip: r.trip,
      from,
      to,
      startsHere: r.start >= week[0],
      endsHere: r.end <= week[6],
    });
  }
  segs.sort((a, b) => a.from - b.from || b.to - a.to);
  const lanes: Segment[][] = [];
  for (const s of segs) {
    const lane = lanes.find((l) => l[l.length - 1].to < s.from);
    if (lane) lane.push(s);
    else lanes.push([s]);
  }
  return lanes;
}

/** YYYY-MM-DD of a date, in UTC or (for "today") the viewer's local day. */
function toKey(d: Date, local = false): string {
  const y = local ? d.getFullYear() : d.getUTCFullYear();
  const m = (local ? d.getMonth() : d.getUTCMonth()) + 1;
  const day = local ? d.getDate() : d.getUTCDate();
  return `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  return toKey(new Date(Date.UTC(y, m - 1 + n, 1))).slice(0, 7);
}

function fmtMonth(month: string): string {
  return new Date(`${month}-01T00:00:00Z`).toLocaleDateString(undefined, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function fmtWeekday(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, {
    weekday: 'short',
    timeZone: 'UTC',
  });
}
