import { useEffect, useState } from 'react';
import { Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Tab, Tabs } from '@mui/material';

import { useStore } from '../state/store';
import AlertPrefsSection from './AlertPrefsSection';
import AutoShareSection from './AutoShareSection';
import HomeAddressSection from './HomeAddressSection';
import HomeZoneSection from './HomeZoneSection';
import PaperSizeSection from './PaperSizeSection';
import FeaturesSection from './FeaturesSection';
import DataExportSection from './DataExportSection';
import EmailsSection from './EmailsSection';
import PushSection from './PushSection';

interface Props {
  open: boolean;
  onClose: () => void;
}

/** Unifies the per-user settings — alert preferences, sharing defaults, home
 * address, a download of their data, and (when email ingest is enabled) email
 * addresses, into one tabbed dialog. Every section auto-saves, so the only
 * footer action is Close. Only the active tab's section is mounted, so each
 * section loads its data when first shown. */
export default function PreferencesDialog({ open, onClose }: Props) {
  const emailEnabled = useStore((s) => s.capabilities.email_ingest_enabled);
  const [tab, setTab] = useState(0);

  // The dialog stays mounted (only `open` toggles), so reset to the first tab
  // each time it opens rather than reopening on whichever tab was last viewed.
  useEffect(() => {
    if (open) setTab(0);
  }, [open]);

  // Built dynamically so the gated Emails tab doesn't leave a hole in the index
  // space when ingest is disabled.
  const tabs = [
    { label: 'Alerts', render: () => <AlertPrefsSection /> },
    { label: 'Push', render: () => <PushSection /> },
    { label: 'Sharing', render: () => <AutoShareSection /> },
    { label: 'Home', render: () => <HomeAddressSection /> },
    { label: 'Itinerary', render: () => (
        <Stack spacing={4}>
          <HomeZoneSection />
          <PaperSizeSection />
        </Stack>
      ),
    },
    { label: 'Features', render: () => <FeaturesSection /> },
    { label: 'Your data', render: () => <DataExportSection /> },
    ...(emailEnabled ? [{ label: 'Emails', render: () => <EmailsSection /> }] : []),
  ];
  const current = Math.min(tab, tabs.length - 1);

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Preferences</DialogTitle>
      <DialogContent dividers>
        <Box sx={{ borderBottom: 1, borderColor: 'divider', mb: 2 }}>
          {/* Scrollable, not fullWidth: with this many tabs the row is wider
              than the sm dialog, and a non-scrollable variant clips the overflow
              off the right edge (hiding the last tabs, e.g. Itinerary/Emails)
              with no way to reach them. */}
          <Tabs
            value={current}
            onChange={(_, v) => setTab(v as number)}
            variant="scrollable"
            scrollButtons="auto"
            allowScrollButtonsMobile
          >
            {tabs.map((t) => (
              <Tab key={t.label} label={t.label} />
            ))}
          </Tabs>
        </Box>
        {tabs[current].render()}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}
