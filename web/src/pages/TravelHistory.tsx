import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Alert, Box, CircularProgress, Paper, Stack, Typography } from '@mui/material';

import { api } from '../api/client';
import type { TravelHistoryResponse } from '../api/types';
import { errorMessage } from '../state/helpers';
import { useStore } from '../state/store';
import { viewerZone } from '../lib/time';
import { todayIn, yearOf, yearRange } from '../lib/travel/dates';
import { periodYear, type Period } from '../lib/travel/period';
import { buildReport, type Filters } from '../lib/travel/figures';
import { prepare } from '../lib/travel/prepare';
import { daysPerCountry, schengenCheck } from '../lib/travel/presence';
import { rewindYears } from '../lib/travel/rewind';
import FilterBar from '../components/travel/FilterBar';
import HeadlineTiles from '../components/travel/HeadlineTiles';
import YearChart from '../components/travel/YearChart';
import PlacesSection from '../components/travel/PlacesSection';
import GettingAroundSection from '../components/travel/GettingAroundSection';
import StaysSection from '../components/travel/StaysSection';
import TravelMap from '../components/travel/TravelMap';
import DaysPerCountrySection from '../components/travel/DaysPerCountrySection';
import RewindMenu from '../components/rewind/RewindMenu';
import { plural } from '../components/travel/format';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Box component="section" sx={{ mt: 3 }}>
      <Typography variant="h6" component="h2" sx={{ mb: 1 }}>
        {title}
      </Typography>
      <Paper variant="outlined" sx={{ p: { xs: 1.5, sm: 2 } }}>
        {children}
      </Paper>
    </Box>
  );
}

// The period a ?year= link opens on, as Aerly Rewind's does; all time without one.
function linkedPeriod(year: string | null, today: string): Period {
  if (year === null || !/^\d{4}$/.test(year)) return 'all';
  const back = yearOf(today) - Number(year);
  if (back === 0) return 'thisYear';
  if (back === 1) return 'lastYear';
  return yearRange(Number(year));
}

/** Travel history: where you have been (or are going), from every trip's plans. */
export default function TravelHistory() {
  const hideMaps = useStore((s) => s.me?.hide_maps ?? false);
  const [data, setData] = useState<TravelHistoryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The viewer's local date, fixed for the visit so the figures don't shift
  // under them at midnight.
  const today = useMemo(() => todayIn(viewerZone()), []);
  const [params] = useSearchParams();
  const [filters, setFilters] = useState<Filters>(() => ({
    period: linkedPeriod(params.get('year'), today),
    when: 'past',
    search: '',
  }));

  useEffect(() => {
    let cancelled = false;
    api
      .travelHistory()
      .then((resp) => {
        if (!cancelled) setData(resp);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const prep = useMemo(() => (data ? prepare(data) : null), [data]);
  const report = useMemo(
    () => (prep ? buildReport(prep, filters, today) : null),
    [prep, filters, today],
  );
  const years = useMemo(() => (prep ? rewindYears(prep, today) : []), [prep, today]);
  // Days per country follow the period but not the search: a count of only
  // some trips would be wrong for the questions it answers.
  const days = useMemo(
    () => (prep && report ? daysPerCountry(prep.trips, report.range) : null),
    [prep, report],
  );
  const schengen = useMemo(
    () => (prep && report ? schengenCheck(prep.trips, report.range) : null),
    [prep, report],
  );

  return (
    <Box sx={{ maxWidth: 960, mx: 'auto', p: { xs: 1.5, sm: 3 } }}>
      <Stack
        direction="row"
        alignItems="center"
        justifyContent="space-between"
        spacing={1}
        sx={{ mb: 2 }}
      >
        <Typography variant="h5" component="h1">
          Travel history
        </Typography>
        {years.length > 0 && <RewindMenu years={years} />}
      </Stack>
      {error ? (
        <Alert severity="error" role="alert">
          {error}
        </Alert>
      ) : !prep || !report || !days ? (
        <Box sx={{ display: 'grid', placeItems: 'center', minHeight: 200 }}>
          <CircularProgress aria-label="Loading travel history" />
        </Box>
      ) : prep.trips.length === 0 ? (
        <Typography color="text.secondary">
          Nothing to show yet. Add plans to your trips and your travel history builds up here.
        </Typography>
      ) : (
        <>
          <FilterBar filters={filters} today={today} onChange={setFilters} />
          {report.trips.length === 0 ? (
            <Alert severity="info" sx={{ mt: 3 }}>
              No trips match these filters.
            </Alert>
          ) : (
            <Box sx={{ mt: 3 }}>
              <HeadlineTiles headline={report.headline} previous={report.previous} />
            </Box>
          )}
          {report.years.length > 0 && (
            <Section title="Year by year">
              <YearChart
                years={report.years}
                selectedYear={periodYear(filters.period)}
                onSelectYear={(y) => setFilters({ ...filters, period: yearRange(y) })}
              />
            </Section>
          )}
          {report.trips.length > 0 && (
            <>
              <Section title="Places">
                <PlacesSection places={report.places} tripById={prep.tripById} />
              </Section>
              <Section title="Getting around">
                <GettingAroundSection data={report.gettingAround} />
              </Section>
              <Section title="Where you stayed">
                <StaysSection stays={report.stays} />
              </Section>
              {!hideMaps && (
                <Section title="Map">
                  <TravelMap data={report.map} />
                </Section>
              )}
            </>
          )}
          <Section title="Days per country">
            <DaysPerCountrySection days={days} schengen={schengen} range={report.range} />
          </Section>
          {report.cancelled > 0 && (
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 2 }}>
              {plural(report.cancelled, 'cancelled plan')} in this period not counted.
            </Typography>
          )}
        </>
      )}
    </Box>
  );
}
