import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Button } from '@mui/material';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';

import type { Trip } from '../../api/types';
import { todayIn, yearOf } from '../../lib/travel/dates';
import { promptYear } from '../../lib/travel/rewind-prompt';
import { viewerZone } from '../../lib/time';
import { tripSpan } from '../../lib/trip-format';

// The last year whose prompt was dismissed on this device, so that next
// year's still shows.
const DISMISSED_KEY = 'aerly.rewind_prompt_dismissed';

function loadDismissed(): number {
  try {
    return Number(window.localStorage.getItem(DISMISSED_KEY));
  } catch {
    return 0; // Storage blocked: treat as not dismissed.
  }
}

// Whether the viewer travelled in a year, as near as the trip list can tell:
// on a trip that has started and has a date in that year.
function travelledIn(trips: Trip[], year: number): boolean {
  const zone = viewerZone();
  return trips.some((t) => {
    const { start, end } = tripSpan(t);
    if (!t.viewer_is_passenger || start === null || start > Date.now()) return false;
    const [from, to] = [start, end ?? start].map((ms) => yearOf(todayIn(zone, new Date(ms))));
    return from <= year && to >= year;
  });
}

/** Offers the latest Aerly Rewind on the trip list around the new year, until
 * it is dismissed. */
export default function RewindPrompt({ trips }: { trips: Trip[] }) {
  const [dismissed, setDismissed] = useState(loadDismissed);
  const year = promptYear(todayIn(viewerZone()));
  if (year === null || dismissed >= year || !travelledIn(trips, year)) return null;

  const dismiss = () => {
    setDismissed(year);
    try {
      window.localStorage.setItem(DISMISSED_KEY, String(year));
    } catch {
      // Storage blocked: it stays dismissed for this visit only.
    }
  };

  return (
    <Alert
      severity="info"
      icon={<AutoAwesomeIcon fontSize="inherit" />}
      onClose={dismiss}
      sx={{ mb: 2, alignItems: 'center' }}
    >
      Your {year} in travel is ready to look back on.{' '}
      <Button size="small" color="inherit" component={Link} to={`/history/rewind/${year}`}>
        Open Aerly Rewind
      </Button>
    </Alert>
  );
}
