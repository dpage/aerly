import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  FormControlLabel,
  MenuItem,
  TextField,
} from '@mui/material';

import { errorMessage } from '../state/helpers';
import { useStore } from '../state/store';
import { useOnlineStatus } from '../pwa';
import type { Trip } from '../api/types';

interface Props {
  open: boolean;
  trip: Trip;
  onClose: () => void;
  /** Called once the plans have moved, with the destination trip's id. */
  onMerged: (toTripId: number) => void;
}

/** Move every plan in a trip into another trip the viewer can edit, for when a
 * split booking or an import quirk produced two trips for one journey (issue
 * #175). The same rights as moving each plan apply; only the owner may also
 * delete the emptied trip. Merging needs the server, so the dialog is
 * read-only offline. */
export default function MergeTripDialog({ open, trip, onClose, onMerged }: Props) {
  const trips = useStore((s) => s.trips);
  const listTrips = useStore((s) => s.listTrips);
  const mergeTrip = useStore((s) => s.mergeTrip);
  const setError = useStore((s) => s.setError);
  const setNotice = useStore((s) => s.setNotice);
  const online = useOnlineStatus();

  const [target, setTarget] = useState<number | ''>('');
  const [deleteSource, setDeleteSource] = useState(false);
  const [busy, setBusy] = useState(false);

  // Reset and refresh the trip list each time the dialog opens, so the targets
  // reflect what the viewer can edit right now (skipped offline).
  useEffect(() => {
    if (!open) return;
    setTarget('');
    setDeleteSource(false);
    if (online) void listTrips();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset only on (re)open / trip switch
  }, [open, trip.id]);

  const targets = useMemo(
    () =>
      trips.filter((t) => t.id !== trip.id && (t.my_role === 'owner' || t.my_role === 'editor')),
    [trips, trip.id],
  );
  const canDelete = trip.my_role === 'owner';

  // The Merge button only enables once a real trip is picked, so the lookup
  // always finds it.
  const handleMerge = async (toTripId: number) => {
    setBusy(true);
    try {
      const dest = targets.find((t) => t.id === toTripId)!;
      const { moved } = await mergeTrip(trip.id, toTripId, deleteSource);
      setNotice({
        message: `Moved ${moved} ${moved === 1 ? 'plan' : 'plans'} to ${dest.name}`,
        severity: 'success',
      });
      onClose();
      onMerged(toTripId);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const ready = online && targets.length > 0;

  return (
    <Dialog open={open} onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>Merge plans into…</DialogTitle>
      <DialogContent>
        {!online ? (
          <Alert severity="info">You&apos;re offline — reconnect to merge this trip.</Alert>
        ) : targets.length === 0 ? (
          <DialogContentText>
            You don&apos;t have another trip to merge this into. Create a trip, or ask to be made an
            editor on one, then try again.
          </DialogContentText>
        ) : (
          <>
            <DialogContentText sx={{ mb: 2 }}>
              Moves every plan in &ldquo;{trip.name}&rdquo;, with its parts, to another trip you can
              edit.
            </DialogContentText>
            <TextField
              select
              fullWidth
              label="Merge into"
              value={target === '' ? '' : String(target)}
              onChange={(e) => setTarget(e.target.value === '' ? '' : Number(e.target.value))}
              slotProps={{ select: { displayEmpty: true }, inputLabel: { shrink: true } }}
            >
              <MenuItem value="" disabled>
                Choose a trip…
              </MenuItem>
              {targets.map((t) => (
                <MenuItem key={t.id} value={String(t.id)}>
                  {t.name}
                </MenuItem>
              ))}
            </TextField>
            {canDelete && (
              <FormControlLabel
                sx={{ mt: 1 }}
                control={
                  <Checkbox
                    checked={deleteSource}
                    onChange={(e) => setDeleteSource(e.target.checked)}
                  />
                }
                label={`Delete "${trip.name}" afterwards`}
              />
            )}
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{ready ? 'Cancel' : 'Close'}</Button>
        {ready && (
          <Button
            variant="contained"
            // Disabled until a trip is picked, so target is a number here.
            onClick={() => void handleMerge(target as number)}
            disabled={busy || target === ''}
          >
            Merge
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
