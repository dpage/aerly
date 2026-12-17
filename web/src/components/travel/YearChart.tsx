import { useState } from 'react';
import {
  Box,
  ButtonBase,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from '@mui/material';

import type { YearRow } from '../../lib/travel/figures';
import { formatCount, formatMiles } from './format';

type Metric = 'nights' | 'trips' | 'countries' | 'miles';

const METRICS: { value: Metric; label: string; unit: (n: number) => string }[] = [
  { value: 'nights', label: 'Nights', unit: (n) => `${formatCount(n)} night${n === 1 ? '' : 's'}` },
  { value: 'trips', label: 'Trips', unit: (n) => `${formatCount(n)} trip${n === 1 ? '' : 's'}` },
  {
    value: 'countries',
    label: 'Countries',
    unit: (n) => `${formatCount(n)} ${n === 1 ? 'country' : 'countries'}`,
  },
  { value: 'miles', label: 'Distance', unit: formatMiles },
];

interface Props {
  years: YearRow[];
  /** The year the period is set to, if it is exactly one calendar year. */
  selectedYear: number | null;
  onSelectYear: (year: number) => void;
}

const CHART_HEIGHT = 140;

/** A bar per year, of the chosen measure; clicking a bar shows that year. */
export default function YearChart({ years, selectedYear, onSelectYear }: Props) {
  const [metric, setMetric] = useState<Metric>('nights');
  const { unit } = METRICS.find((m) => m.value === metric)!;
  const max = Math.max(1, ...years.map((y) => y[metric]));

  return (
    <Box>
      <ToggleButtonGroup
        exclusive
        size="small"
        value={metric}
        onChange={(_, v: Metric | null) => v && setMetric(v)}
        aria-label="Chart measure"
        sx={{ mb: 1.5, flexWrap: 'wrap' }}
      >
        {METRICS.map((m) => (
          <ToggleButton key={m.value} value={m.value}>
            {m.label}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
      <Box sx={{ display: 'flex', alignItems: 'flex-end', gap: 0.5, overflowX: 'auto', pb: 0.5 }}>
        {years.map((y) => {
          const value = y[metric];
          const selected = y.year === selectedYear;
          return (
            <Tooltip key={y.year} title={`${y.year}: ${unit(value)}`}>
              <ButtonBase
                onClick={() => onSelectYear(y.year)}
                aria-label={`${y.year}: ${unit(value)}`}
                aria-pressed={selected}
                sx={{
                  flex: '1 0 36px',
                  maxWidth: 72,
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'flex-end',
                  height: CHART_HEIGHT + 24,
                  borderRadius: 1,
                }}
              >
                <Box
                  sx={{
                    width: '70%',
                    height: Math.max(2, (value / max) * CHART_HEIGHT),
                    bgcolor: selected ? 'secondary.main' : 'primary.main',
                    opacity: value === 0 ? 0.3 : 1,
                    borderRadius: '4px 4px 0 0',
                  }}
                />
                <Typography variant="caption" sx={{ mt: 0.5 }}>
                  {y.year}
                </Typography>
              </ButtonBase>
            </Tooltip>
          );
        })}
      </Box>
    </Box>
  );
}
