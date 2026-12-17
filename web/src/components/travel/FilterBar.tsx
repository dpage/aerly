import {
  FormControl,
  InputAdornment,
  InputLabel,
  MenuItem,
  Select,
  Stack,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';

import type { Filters } from '../../lib/travel/figures';
import { periodRange, type PeriodKey, type When } from '../../lib/travel/period';

interface Props {
  filters: Filters;
  today: string;
  onChange: (filters: Filters) => void;
}

type PeriodChoice = PeriodKey | 'custom';

function periodLabels(when: When): [PeriodChoice, string][] {
  return [
    ['thisYear', 'This year'],
    // Last year is wholly in the past, so the upcoming view leaves it out.
    ...(when === 'past' ? [['lastYear', 'Last year'] as [PeriodChoice, string]] : []),
    ['last12', when === 'past' ? 'Last 12 months' : 'Next 12 months'],
    ['all', when === 'past' ? 'All time' : 'Everything ahead'],
    ['custom', 'Custom dates'],
  ];
}

/** The period, past or upcoming, and place search that every section follows. */
export default function FilterBar({ filters, today, onChange }: Props) {
  const { period, when, search } = filters;
  const choice: PeriodChoice = typeof period === 'string' ? period : 'custom';

  const pickPeriod = (next: PeriodChoice) => {
    if (next !== 'custom') {
      onChange({ ...filters, period: next });
      return;
    }
    // Start the custom dates from what is showing now, or this year when the
    // current period is open-ended.
    const r = periodRange(period, when, today);
    const year = today.slice(0, 4);
    onChange({
      ...filters,
      period: { from: r.from ?? `${year}-01-01`, to: r.to ?? `${year}-12-31` },
    });
  };

  const pickWhen = (next: When) => {
    // Last year has nothing ahead of it, so fall back to everything ahead.
    const p = next === 'upcoming' && period === 'lastYear' ? 'all' : period;
    onChange({ ...filters, when: next, period: p });
  };

  const setBound = (key: 'from' | 'to', value: string) => {
    if (typeof period === 'string' || !value) return;
    onChange({ ...filters, period: { ...period, [key]: value } });
  };

  return (
    <Stack
      direction={{ xs: 'column', sm: 'row' }}
      spacing={1.5}
      useFlexGap
      flexWrap="wrap"
      alignItems={{ xs: 'stretch', sm: 'center' }}
    >
      <ToggleButtonGroup
        exclusive
        size="small"
        value={when}
        onChange={(_, v: When | null) => v && pickWhen(v)}
        aria-label="Past or upcoming"
      >
        <ToggleButton value="past">Past</ToggleButton>
        <ToggleButton value="upcoming">Upcoming</ToggleButton>
      </ToggleButtonGroup>
      <FormControl size="small" sx={{ minWidth: 170 }}>
        <InputLabel id="travel-period-label">Period</InputLabel>
        <Select
          labelId="travel-period-label"
          label="Period"
          value={choice}
          onChange={(e) => pickPeriod(e.target.value as PeriodChoice)}
        >
          {periodLabels(when).map(([value, label]) => (
            <MenuItem key={value} value={value}>
              {label}
            </MenuItem>
          ))}
        </Select>
      </FormControl>
      {typeof period !== 'string' && (
        <Stack direction="row" spacing={1}>
          <TextField
            size="small"
            type="date"
            label="From"
            value={period.from}
            onChange={(e) => setBound('from', e.target.value)}
            slotProps={{ inputLabel: { shrink: true } }}
          />
          <TextField
            size="small"
            type="date"
            label="To"
            value={period.to}
            onChange={(e) => setBound('to', e.target.value)}
            slotProps={{ inputLabel: { shrink: true } }}
          />
        </Stack>
      )}
      <TextField
        size="small"
        placeholder="Search a city or country"
        value={search}
        onChange={(e) => onChange({ ...filters, search: e.target.value })}
        sx={{ flexGrow: 1, minWidth: 200 }}
        slotProps={{
          htmlInput: { 'aria-label': 'Search places' },
          input: {
            startAdornment: (
              <InputAdornment position="start">
                <SearchIcon fontSize="small" />
              </InputAdornment>
            ),
          },
        }}
      />
    </Stack>
  );
}
