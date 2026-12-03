import { useState } from 'react';
import { Checkbox, FormControlLabel, FormGroup, Stack, Typography } from '@mui/material';

import type { MapsProvider, RideService } from '../api/types';
import { MAPS_PROVIDERS, RIDE_SERVICES } from '../lib/directions';
import { errorMessage } from '../state/helpers';
import { useStore } from '../state/store';

/** Lets the signed-in user hide features they don't use, to declutter the UI.
 * Everything is shown by default; ticking a box hides that feature. Saves
 * immediately; on failure the canonical value from `me` re-renders the box. */
export default function FeaturesSection() {
  const me = useStore((s) => s.me);
  const setHiddenFeatures = useStore((s) => s.setHiddenFeatures);
  const setError = useStore((s) => s.setError);
  // When the server has no POI resolver, Explore is unavailable app-wide, so
  // there's nothing to offer hiding — drop the toggle entirely.
  const exploreEnabled = useStore((s) => s.capabilities?.explore_enabled ?? true);

  const hideExplore = me?.hide_explore ?? false;
  const hideMaps = me?.hide_maps ?? false;
  const rideServices = me?.ride_services ?? [];
  const hiddenMaps = me?.hidden_map_services ?? [];
  // Each Directions checkbox sends a whole list, built from `me`, which only
  // updates once a save returns; hold them all disabled until then so a quick
  // second tick can't overwrite the first with a list that lacks it.
  const [listPending, setListPending] = useState(false);

  const save = async (patch: {
    hide_explore?: boolean;
    hide_maps?: boolean;
    ride_services?: RideService[];
    hidden_map_services?: MapsProvider[];
  }) => {
    try {
      await setHiddenFeatures(patch);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const saveList = (patch: {
    ride_services?: RideService[];
    hidden_map_services?: MapsProvider[];
  }) => {
    setListPending(true);
    void save(patch).finally(() => setListPending(false));
  };

  return (
    <Stack spacing={2}>
      <Typography variant="body2" color="text.secondary">
        Hide features you don&rsquo;t use to keep the interface tidy. Everything is shown unless you
        hide it here, and you can turn anything back on at any time.
      </Typography>
      <FormGroup>
        {exploreEnabled && (
          <>
            <FormControlLabel
              control={
                <Checkbox
                  checked={hideExplore}
                  onChange={(e) => void save({ hide_explore: e.target.checked })}
                />
              }
              label="Hide Explore"
            />
            <Typography variant="caption" color="text.secondary" sx={{ ml: 4, mt: -0.5, mb: 1 }}>
              Removes the Explore tab and the &ldquo;Explore nearby&rdquo; button on accommodation.
            </Typography>
          </>
        )}
        <FormControlLabel
          control={
            <Checkbox
              checked={hideMaps}
              onChange={(e) => void save({ hide_maps: e.target.checked })}
            />
          }
          label="Hide maps"
        />
        <Typography variant="caption" color="text.secondary" sx={{ ml: 4, mt: -0.5 }}>
          Removes the trip Map tab and the Tracker. The map inside Explore is unaffected.
        </Typography>
      </FormGroup>
      <Typography variant="subtitle2">Maps apps</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mt: -1.5 }}>
        Choose which maps apps a plan&rsquo;s Directions menu offers.
      </Typography>
      <FormGroup>
        {MAPS_PROVIDERS.map((p) => (
          <FormControlLabel
            key={p.value}
            control={
              <Checkbox
                checked={!hiddenMaps.includes(p.value)}
                disabled={listPending}
                onChange={(e) =>
                  saveList({
                    hidden_map_services: e.target.checked
                      ? hiddenMaps.filter((v) => v !== p.value)
                      : [...hiddenMaps, p.value],
                  })
                }
              />
            }
            label={`Show ${p.label}`}
          />
        ))}
      </FormGroup>
      <Typography variant="subtitle2">Ride services</Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mt: -1.5 }}>
        Add a ride service to a plan&rsquo;s Directions menu, to book a ride from where you are to
        the plan&rsquo;s location. The links open the service&rsquo;s app, so they appear on phones
        and tablets only. Aerly can&rsquo;t tell whether a service operates there, so only tick the
        ones you use.
      </Typography>
      <FormGroup>
        {RIDE_SERVICES.map((r) => (
          <FormControlLabel
            key={r.value}
            control={
              <Checkbox
                checked={rideServices.includes(r.value)}
                disabled={listPending}
                onChange={(e) =>
                  saveList({
                    ride_services: e.target.checked
                      ? [...rideServices, r.value]
                      : rideServices.filter((v) => v !== r.value),
                  })
                }
              />
            }
            label={`Show ${r.label}`}
          />
        ))}
      </FormGroup>
    </Stack>
  );
}
