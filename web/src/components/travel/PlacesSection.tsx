import { Fragment, useMemo, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import {
  Collapse,
  Link,
  List,
  ListItem,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TableSortLabel,
  Tabs,
  Typography,
} from '@mui/material';

import type { PlaceRow } from '../../lib/travel/figures';
import type { PreparedTrip } from '../../lib/travel/prepare';
import { formatDate } from './format';

type Level = 'countries' | 'cities';
type SortKey = 'name' | 'trips' | 'nights' | 'lastVisit';

const COLUMNS: { key: SortKey; label: string; numeric: boolean }[] = [
  { key: 'name', label: 'Place', numeric: false },
  { key: 'trips', label: 'Trips', numeric: true },
  { key: 'nights', label: 'Nights', numeric: true },
  { key: 'lastVisit', label: 'Last visit', numeric: true },
];

interface Props {
  places: { countries: PlaceRow[]; cities: PlaceRow[] };
  tripById: Map<number, PreparedTrip>;
}

function compare(a: PlaceRow, b: PlaceRow, key: SortKey): number {
  const x = a[key];
  const y = b[key];
  return typeof x === 'number' && typeof y === 'number'
    ? x - y
    : String(x).localeCompare(String(y));
}

/** Countries or cities visited, sortable; a row opens the trips that went there. */
export default function PlacesSection({ places, tripById }: Props) {
  const [level, setLevel] = useState<Level>('countries');
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'trips', desc: true });
  const [open, setOpen] = useState<string | null>(null);

  const rows = useMemo(() => {
    const list = [...places[level]];
    // A stable sort keeps the default most-visited order between ties.
    list.sort((a, b) => (sort.desc ? -1 : 1) * compare(a, b, sort.key));
    return list;
  }, [places, level, sort]);

  const sortBy = (key: SortKey) =>
    setSort((s) => ({ key, desc: s.key === key ? !s.desc : key !== 'name' }));

  return (
    <>
      <Tabs
        value={level}
        onChange={(_, v: Level) => {
          setLevel(v);
          setOpen(null);
        }}
        sx={{ borderBottom: 1, borderColor: 'divider' }}
      >
        <Tab label={`Countries (${places.countries.length})`} value="countries" />
        <Tab label={`Cities (${places.cities.length})`} value="cities" />
      </Tabs>
      {rows.length === 0 ? (
        <Typography variant="body2" color="text.secondary" sx={{ py: 2 }}>
          No places recorded in this period.
        </Typography>
      ) : (
        <TableContainer sx={{ overflowX: 'auto' }}>
          <Table size="small">
            <TableHead>
              <TableRow>
                {COLUMNS.map((c) => (
                  <TableCell key={c.key} align={c.numeric ? 'right' : 'left'}>
                    <TableSortLabel
                      active={sort.key === c.key}
                      direction={sort.key === c.key && !sort.desc ? 'asc' : 'desc'}
                      onClick={() => sortBy(c.key)}
                    >
                      {c.label}
                    </TableSortLabel>
                  </TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((r) => {
                const expanded = open === r.key;
                return (
                  <Fragment key={r.key}>
                    <TableRow
                      hover
                      onClick={() => setOpen(expanded ? null : r.key)}
                      aria-expanded={expanded}
                      sx={{
                        cursor: 'pointer',
                        '& > td': { borderBottom: expanded ? 0 : undefined },
                      }}
                    >
                      <TableCell>{r.name}</TableCell>
                      <TableCell align="right">{r.trips}</TableCell>
                      <TableCell align="right">{r.nights}</TableCell>
                      <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                        {formatDate(r.lastVisit)}
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell colSpan={4} sx={{ py: 0, borderBottom: expanded ? undefined : 0 }}>
                        <Collapse in={expanded} unmountOnExit>
                          <List dense disablePadding sx={{ py: 0.5 }}>
                            {r.tripIds
                              .map((id) => tripById.get(id))
                              .filter((t): t is PreparedTrip => t !== undefined)
                              .map((trip) => (
                                <ListItem key={trip.id} disableGutters>
                                  <Link component={RouterLink} to={`/trips/${trip.id}`}>
                                    {trip.name}
                                  </Link>
                                  <Typography
                                    variant="caption"
                                    color="text.secondary"
                                    sx={{ ml: 1 }}
                                  >
                                    {formatDate(trip.spanStart)}
                                  </Typography>
                                </ListItem>
                              ))}
                          </List>
                        </Collapse>
                      </TableCell>
                    </TableRow>
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
    </>
  );
}
