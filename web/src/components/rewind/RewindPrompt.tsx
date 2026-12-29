import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Button } from '@mui/material';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';

import { api } from '../../api/client';
import type { Trip } from '../../api/types';
import { todayIn } from '../../lib/travel/dates';
import { promptYear } from '../../lib/travel/rewind-prompt';
import { viewerZone } from '../../lib/time';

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

// Whether there is a Rewind for a year, by the rule the travel history page
// lists them with. The figures code is loaded only when it is needed, to keep
// it out of the main bundle.
async function hasRewind(year: number, today: string): Promise<boolean> {
  const [data, { prepare }, { rewindYears }] = await Promise.all([
    api.travelHistory(),
    import('../../lib/travel/prepare'),
    import('../../lib/travel/rewind'),
  ]);
  return rewindYears(prepare(data), today).includes(year);
}

/** Offers the latest Aerly Rewind on the trip list around the new year, until
 * it is dismissed. */
export default function RewindPrompt({ trips }: { trips: Trip[] }) {
  const [dismissed, setDismissed] = useState(loadDismissed);
  const [offered, setOffered] = useState<number | null>(null);
  const today = todayIn(viewerZone());
  const year = promptYear(today);
  const wanted = year !== null && dismissed < year && trips.length > 0;

  useEffect(() => {
    if (!wanted) return;
    let cancelled = false;
    hasRewind(year, today)
      .then((has) => {
        if (!cancelled) setOffered(has ? year : null);
      })
      // Nothing was asked for, so a failure only means there is no prompt.
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [wanted, year, today]);

  if (!wanted || offered !== year) return null;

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
