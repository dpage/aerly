import { Box, Paper, Typography } from '@mui/material';

import type { Headline } from '../../lib/travel/figures';
import { deltaText, formatCount, formatKm, formatMiles, plural } from './format';

interface Props {
  headline: Headline;
  previous: { headline: Headline; label: string } | null;
}

const TILES: { key: keyof Headline; label: string; format?: (n: number) => string }[] = [
  { key: 'trips', label: 'Trips' },
  { key: 'nights', label: 'Nights away' },
  { key: 'days', label: 'Days away' },
  { key: 'countries', label: 'Countries' },
  { key: 'cities', label: 'Cities' },
  { key: 'miles', label: 'Distance', format: formatMiles },
];

/** The headline figures for the period, each with its change on the previous
 * period where there is one to compare. */
export default function HeadlineTiles({ headline, previous }: Props) {
  return (
    <Box
      sx={{
        display: 'grid',
        gap: 1.5,
        gridTemplateColumns: { xs: 'repeat(2, 1fr)', sm: 'repeat(3, 1fr)' },
      }}
    >
      {TILES.map(({ key, label, format = formatCount }) => (
        <Paper key={key} variant="outlined" sx={{ p: 1.5 }} data-testid={`tile-${key}`}>
          <Typography variant="caption" color="text.secondary">
            {label}
          </Typography>
          <Typography variant="h5" sx={{ fontVariantNumeric: 'tabular-nums' }}>
            {format(headline[key])}
          </Typography>
          {key === 'miles' && headline.miles > 0 && (
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
              {formatKm(headline.miles)}
            </Typography>
          )}
          {previous && (
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
              {deltaText(headline[key], previous.headline[key], previous.label, format)}
            </Typography>
          )}
          {key === 'nights' && headline.noAccommodationNights > 0 && (
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
              {plural(headline.noAccommodationNights, 'night')} with no accommodation recorded
            </Typography>
          )}
        </Paper>
      ))}
    </Box>
  );
}
