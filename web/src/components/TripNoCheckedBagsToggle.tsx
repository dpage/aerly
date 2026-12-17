import { useEffect, useState } from 'react';
import { FormControlLabel, Switch } from '@mui/material';

import { errorMessage } from '../state/helpers';
import { useStore } from '../state/store';
import type { Trip } from '../api/types';

interface Props {
  trip: Trip;
}

/** The viewer's "No checked bags" switch for a trip (#180). When on, baggage
 * belt alerts for the trip's flights are not sent to them; every other flight
 * alert still is. */
export default function TripNoCheckedBagsToggle({ trip }: Props) {
  const setTripNoCheckedBags = useStore((s) => s.setTripNoCheckedBags);
  const setError = useStore((s) => s.setError);

  const [on, setOn] = useState(trip.no_checked_bags);
  const [busy, setBusy] = useState(false);

  // Resync when the trip reloads underneath us (e.g. after the PUT/DELETE).
  useEffect(() => {
    setOn(trip.no_checked_bags);
  }, [trip.no_checked_bags]);

  const apply = async (next: boolean) => {
    setBusy(true);
    setOn(next); // optimistic; revert on failure
    try {
      await setTripNoCheckedBags(trip.id, next);
    } catch (err) {
      setOn(!next);
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormControlLabel
      control={
        <Switch
          checked={on}
          disabled={busy}
          onChange={(e) => void apply(e.target.checked)}
          inputProps={{ 'aria-label': 'No checked bags on this trip (no baggage belt alerts)' }}
        />
      }
      label="No checked bags"
    />
  );
}
