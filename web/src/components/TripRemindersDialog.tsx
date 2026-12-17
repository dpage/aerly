import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
} from '@mui/material';

import type { Trip } from '../api/types';
import TripReminderToggle from './TripReminderToggle';

interface Props {
  open: boolean;
  trip: Trip;
  onClose: () => void;
}

/** Trip-level reminder settings, opened from the trip page's Reminders action
 * rather than sitting on the page itself, where it took a row on every trip
 * (#181). Each member's opt-in is their own, so viewers get it too. */
export default function TripRemindersDialog({ open, trip, onClose }: Props) {
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="xs">
      <DialogTitle>Reminders</DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          Get a reminder before every plan on this trip. Reminders arrive in-app and by email, and
          as a push notification if you have push notifications on. A plan&apos;s own Reminder
          setting overrides this one.
        </Typography>
        <TripReminderToggle trip={trip} />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Done</Button>
      </DialogActions>
    </Dialog>
  );
}
