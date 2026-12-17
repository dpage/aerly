import { Fragment, useState } from 'react';
import {
  Box,
  Collapse,
  IconButton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';

import type { FlightHighlights, GettingAround } from '../../lib/travel/figures';
import { MODES } from '../../lib/travel/prepare';
import { planTypeLabel } from '../../lib/trip-format';
import { formatDistance, formatDuration, formatMiles, plural } from './format';

/** Journeys and distance by each way of getting around; the flights row opens
 * the flight details. */
export default function GettingAroundSection({ data }: { data: GettingAround }) {
  const [flightsOpen, setFlightsOpen] = useState(false);
  const modes = MODES.filter((m) => data.modes[m].count > 0);
  if (modes.length === 0) {
    return (
      <Typography variant="body2" color="text.secondary">
        No journeys recorded in this period.
      </Typography>
    );
  }
  return (
    <TableContainer sx={{ overflowX: 'auto' }}>
      <Table size="small">
        <TableHead>
          <TableRow>
            <TableCell>How</TableCell>
            <TableCell align="right">Journeys</TableCell>
            <TableCell align="right">Distance</TableCell>
            <TableCell padding="checkbox" />
          </TableRow>
        </TableHead>
        <TableBody>
          {modes.map((m) => {
            const row = data.modes[m];
            const isFlight = m === 'flight';
            return (
              <Fragment key={m}>
                <TableRow>
                  <TableCell>{planTypeLabel(m)}</TableCell>
                  <TableCell align="right">{row.count}</TableCell>
                  <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                    {formatDistance(row.miles)}
                  </TableCell>
                  <TableCell padding="checkbox">
                    {isFlight && (
                      <IconButton
                        size="small"
                        aria-label={flightsOpen ? 'Hide flight details' : 'Show flight details'}
                        aria-expanded={flightsOpen}
                        onClick={() => setFlightsOpen((o) => !o)}
                      >
                        {flightsOpen ? <ExpandLessIcon /> : <ExpandMoreIcon />}
                      </IconButton>
                    )}
                  </TableCell>
                </TableRow>
                {isFlight && (
                  <TableRow>
                    <TableCell
                      colSpan={4}
                      sx={{ py: 0, borderBottom: flightsOpen ? undefined : 0 }}
                    >
                      <Collapse in={flightsOpen} unmountOnExit>
                        <FlightDetails f={data.flights} />
                      </Collapse>
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

function FlightDetails({ f }: { f: FlightHighlights }) {
  const rows: [string, string][] = [
    ['Time in the air', formatDuration(f.minutes)],
    ['Airports', String(f.airports)],
    [
      'Longest flight',
      f.longest
        ? `${f.longest.ident} · ${f.longest.origin} → ${f.longest.dest} · ${formatMiles(f.longest.miles)}`
        : 'None',
    ],
    [
      'Most-visited airport',
      f.mostVisited ? `${f.mostVisited.iata} (${plural(f.mostVisited.count, 'visit')})` : 'None',
    ],
    [
      'Most-used airline',
      f.mostAirline ? `${f.mostAirline.code} (${plural(f.mostAirline.count, 'flight')})` : 'None',
    ],
    ['Airlines', String(f.airlines)],
    ...(f.earthLaps >= 0.1
      ? [['Around the Earth', `${f.earthLaps.toFixed(1)} laps`] as [string, string]]
      : []),
  ];
  return (
    <Stack spacing={0.75} sx={{ py: 1.5 }}>
      {rows.map(([label, value]) => (
        <Box
          key={label}
          sx={{ display: 'flex', justifyContent: 'space-between', gap: 2, alignItems: 'baseline' }}
        >
          <Typography variant="body2" color="text.secondary">
            {label}
          </Typography>
          <Typography variant="body2" sx={{ textAlign: 'right' }}>
            {value}
          </Typography>
        </Box>
      ))}
    </Stack>
  );
}
