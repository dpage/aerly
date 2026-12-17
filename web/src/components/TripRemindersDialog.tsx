import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Typography,
} from '@mui/material';

import type { Trip } from '../api/types';
import TripReminderToggle from './TripReminderToggle';
import TripNoCheckedBagsToggle from './TripNoCheckedBagsToggle';

interface Props {
  open: boolean;
  trip: Trip;
  onClose: () => void;
}

/** Trip-level reminder settings, opened from the trip page's Reminders action
 * rather than sitting on the page itself, where it took a row on every trip
 * (#181). Each member's opt-in is their own, so viewers get it too. It also
 * holds the member's own "No checked bags" switch (#180), the other per-trip
 * notification setting. */
export default function TripRemindersDialog({ open, trip, onClose }: Props) {
  return (
    // keepMounted: the toggle holds the in-flight save's busy flag, and closing
    // then reopening must not reset it and let a second write race the first.
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="xs" keepMounted>
      <DialogTitle>Reminders</DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          Get a reminder before every plan on this trip. Reminders arrive in-app and by email, and
          as a push notification if you have push notifications on. A plan&apos;s own Reminder
          setting overrides this one.
        </Typography>
        <TripReminderToggle trip={trip} />
        <Divider sx={{ my: 2 }} />
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
          Travelling with hand luggage only? Turn this on and you won&apos;t be told which baggage
          belt your flights on this trip arrive at. Your other flight alerts are unaffected.
        </Typography>
        <TripNoCheckedBagsToggle trip={trip} />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Done</Button>
      </DialogActions>
    </Dialog>
  );
}
