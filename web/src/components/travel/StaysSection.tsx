import type { ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Box, Link, Stack, Typography } from '@mui/material';

import type { Stays } from '../../lib/travel/figures';
import { formatDate, plural } from './format';

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 2, alignItems: 'baseline' }}>
      <Typography variant="body2" color="text.secondary">
        {label}
      </Typography>
      <Typography variant="body2" component="div" sx={{ textAlign: 'right' }}>
        {children}
      </Typography>
    </Box>
  );
}

/** Accommodation nights by kind, the place stayed most and the longest stay. */
export default function StaysSection({ stays }: { stays: Stays }) {
  const { byKind, mostStayed, longest } = stays;
  if (byKind.length === 0 || !mostStayed || !longest) {
    return (
      <Typography variant="body2" color="text.secondary">
        No accommodation recorded in this period.
      </Typography>
    );
  }
  return (
    <Stack spacing={0.75}>
      {byKind.map((k) => (
        <Row key={k.kind} label={k.kind}>
          {plural(k.nights, 'night')}
        </Row>
      ))}
      <Row label="Stayed most">
        {mostStayed.name} ({plural(mostStayed.nights, 'night')})
      </Row>
      <Row label="Longest stay">
        <Link component={RouterLink} to={`/trips/${longest.tripId}`}>
          {longest.name}
        </Link>
        , {plural(longest.nights, 'night')} from {formatDate(longest.from)}
      </Row>
    </Stack>
  );
}
