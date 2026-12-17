import {
  Alert,
  Box,
  Button,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import DownloadIcon from '@mui/icons-material/Download';

import type { DateRange } from '../../lib/travel/period';
import {
  csvFilename,
  toCSV,
  type DaysPerCountry,
  type SchengenCheck,
} from '../../lib/travel/presence';
import { formatDate, plural } from './format';

interface Props {
  days: DaysPerCountry;
  schengen: SchengenCheck | null;
  range: DateRange;
}

function download(d: DaysPerCountry, range: DateRange) {
  const blob = new Blob([toCSV(d)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = csvFilename(d, range);
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/** Days in each country, the Schengen 90/180 count and a CSV of the days. */
export default function DaysPerCountrySection({ days, schengen, range }: Props) {
  const showSchengen = schengen !== null && schengen.peak.count > 0;
  return (
    <Box>
      <Alert severity="info" sx={{ mb: 2 }}>
        A day counts in every country your plans put you in that day, so a travel day can count in
        two. A day with no place is inferred where it can be: between journeys that arrive in and
        leave from the same country, or from the trip&apos;s country. This is not legal or tax
        advice: a missing plan makes the count wrong.
      </Alert>
      {days.countries.length === 0 && days.unknownDays === 0 ? (
        <Typography variant="body2" color="text.secondary">
          No days recorded in this period.
        </Typography>
      ) : (
        <>
          <TableContainer sx={{ overflowX: 'auto' }}>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Country</TableCell>
                  <TableCell align="right">Days</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {days.countries.map((c) => (
                  <TableRow key={c.code}>
                    <TableCell>{c.name}</TableCell>
                    <TableCell align="right">{c.days}</TableCell>
                  </TableRow>
                ))}
                {days.unknownDays > 0 && (
                  <TableRow>
                    <TableCell sx={{ fontStyle: 'italic' }}>No location recorded</TableCell>
                    <TableCell align="right">{days.unknownDays}</TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </TableContainer>
          {days.inferredDays > 0 && (
            <Typography
              variant="body2"
              color="text.secondary"
              sx={{ mt: 1 }}
              data-testid="days-inferred"
            >
              {plural(days.inferredDays, 'day')} {days.inferredDays === 1 ? 'is' : 'are'} inferred
              rather than recorded; the CSV marks which.
            </Typography>
          )}
          <Button startIcon={<DownloadIcon />} onClick={() => download(days, range)} sx={{ mt: 1 }}>
            Download CSV
          </Button>
        </>
      )}
      {showSchengen && (
        <Alert
          severity={schengen.over ? 'warning' : 'success'}
          sx={{ mt: 2 }}
          data-testid="schengen-check"
        >
          <Typography variant="body2" sx={{ fontWeight: 600 }}>
            Schengen area: {schengen.asAt.count} of 90 days in the 180 days to{' '}
            {formatDate(schengen.asAt.date)}
          </Typography>
          <Typography variant="body2">
            The highest in this period is {plural(schengen.peak.count, 'day')}, on{' '}
            {formatDate(schengen.peak.date)}.{schengen.over && ' That is over the 90-day limit.'}
          </Typography>
          {schengen.unknownDays > 0 && (
            <Typography variant="body2" data-testid="schengen-unknown">
              {plural(schengen.unknownDays, 'day')} of your trips in these 180 days{' '}
              {schengen.unknownDays === 1 ? 'has' : 'have'} no location recorded, so the count may
              be too low.
            </Typography>
          )}
          {schengen.inferredDays > 0 && (
            <Typography variant="body2" data-testid="schengen-inferred">
              {plural(schengen.inferredDays, 'day')} of the {schengen.asAt.count}{' '}
              {schengen.inferredDays === 1 ? 'is' : 'are'} inferred rather than recorded.
            </Typography>
          )}
        </Alert>
      )}
    </Box>
  );
}
