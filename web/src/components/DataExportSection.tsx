import { useState } from 'react';
import { Button, MenuItem, Stack, TextField, Typography } from '@mui/material';
import DownloadIcon from '@mui/icons-material/Download';

import { api } from '../api/client';
import type { AutoShareRole } from '../api/types';
import { userName } from '../lib/format';
import { useFriendUsers } from '../state/friendUsers';
import { errorMessage } from '../state/helpers';
import { useStore } from '../state/store';

const ME = 'me';
const ANYONE = 'all';

const SHARES: { value: AutoShareRole; label: string }[] = [
  { value: 'editor', label: 'Editor' },
  { value: 'viewer', label: 'Viewer' },
  { value: 'passenger', label: 'Passenger' },
];

// A multiple select hands back an array, but types its value as a string.
const chosen = (value: unknown) => value as string[];

/** Downloads the signed-in user's trips and plans as one JSON file, as a
 * Preferences tab. Their own trips by default; friends' trips only when picked,
 * and then optionally only those shared in particular ways. */
export default function DataExportSection() {
  const setError = useStore((s) => s.setError);
  const friends = useFriendUsers();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [owner, setOwner] = useState<string[]>([ME]);
  const [share, setShare] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const ownOnly = owner.length === 1 && owner[0] === ME;
  const reversed = from !== '' && to !== '' && to < from;

  // Anyone stands alone: picking it drops the others, and picking one of the
  // others drops it. Clearing the lot goes back to the default.
  const pickOwner = (next: string[]) => {
    if (next.length === 0) setOwner([ME]);
    else if (!next.includes(ANYONE)) setOwner(next);
    else setOwner(owner.includes(ANYONE) && next.length > 1 ? next.filter((o) => o !== ANYONE) : [ANYONE]);
  };

  const ownerLabel = (value: string) => {
    if (value === ME) return 'Me';
    if (value === ANYONE) return 'Anyone';
    const friend = friends.find((u) => String(u.id) === value);
    return friend ? userName(friend) : `User #${value}`;
  };

  const download = async () => {
    setBusy(true);
    try {
      await api.exportMyData({ from, to, owner, share: ownOnly ? [] : (share as AutoShareRole[]) });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Stack spacing={2}>
      <Typography variant="body2" color="text.secondary">
        Save your trips, with all their plans and details, as one JSON file to keep as a backup or
        load into other software. It contains only what you can see in the app. Attachments are
        listed, but the files themselves aren&apos;t included.
      </Typography>
      <TextField
        select
        size="small"
        label="Trip owner"
        value={owner as unknown as string}
        onChange={(e) => pickOwner(chosen(e.target.value))}
        slotProps={{
          select: {
            multiple: true,
            renderValue: (v) => chosen(v).map(ownerLabel).join(', '),
          },
        }}
      >
        <MenuItem value={ME}>Me</MenuItem>
        <MenuItem value={ANYONE}>Anyone</MenuItem>
        {friends.map((u) => (
          <MenuItem key={u.id} value={String(u.id)}>
            {userName(u)}
          </MenuItem>
        ))}
      </TextField>
      <TextField
        select
        size="small"
        label="Shared with me as"
        value={(ownOnly ? [] : share) as unknown as string}
        onChange={(e) => setShare(chosen(e.target.value))}
        disabled={ownOnly}
        helperText={
          ownOnly
            ? 'Only applies to trips other people own.'
            : 'Your own trips, if chosen, are not affected.'
        }
        slotProps={{
          select: {
            multiple: true,
            displayEmpty: true,
            renderValue: (v) =>
              SHARES.filter((s) => chosen(v).includes(s.value))
                .map((s) => s.label)
                .join(', ') || 'Any',
          },
          inputLabel: { shrink: true },
        }}
      >
        {SHARES.map((s) => (
          <MenuItem key={s.value} value={s.value}>
            {s.label}
          </MenuItem>
        ))}
      </TextField>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
        <TextField
          size="small"
          type="date"
          label="From"
          fullWidth
          value={from}
          onChange={(e) => setFrom(e.target.value)}
          slotProps={{ inputLabel: { shrink: true } }}
        />
        <TextField
          size="small"
          type="date"
          label="To"
          fullWidth
          value={to}
          onChange={(e) => setTo(e.target.value)}
          error={reversed}
          helperText={reversed ? 'This is before the From date.' : undefined}
          slotProps={{ inputLabel: { shrink: true } }}
        />
      </Stack>
      <Typography variant="body2" color="text.secondary">
        Leave the dates blank for every trip. Otherwise you get each trip with at least one day in
        the range, exported whole, and trips with no dates are left out.
      </Typography>
      <Button
        variant="contained"
        startIcon={<DownloadIcon />}
        onClick={() => void download()}
        disabled={busy || reversed}
        sx={{ alignSelf: 'flex-start' }}
      >
        {busy ? 'Preparing…' : 'Download your data'}
      </Button>
    </Stack>
  );
}
