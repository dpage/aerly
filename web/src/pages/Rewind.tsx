import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { Alert, Box, Button, CircularProgress } from '@mui/material';

import { api } from '../api/client';
import type { TravelHistoryResponse } from '../api/types';
import Deck from '../components/rewind/Deck';
import { MAP_WIDTH } from '../components/rewind/CardArt';
import { visuallyHidden } from '../components/rewind/visually-hidden';
import { viewerZone } from '../lib/time';
import { todayIn } from '../lib/travel/dates';
import { prepare } from '../lib/travel/prepare';
import { buildRewind, rewindCards } from '../lib/travel/rewind';
import { COUNTRIES_URL, countryShapes, type CountryShape } from '../lib/travel/world-map';
import { errorMessage } from '../state/helpers';
import { useStore } from '../state/store';

async function fetchShapes(): Promise<CountryShape[]> {
  const res = await fetch(COUNTRIES_URL);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return countryShapes((await res.json()) as GeoJSON.FeatureCollection, MAP_WIDTH);
}

/** Aerly Rewind: a year of the travel history as full-screen cards. */
export default function Rewind() {
  const { year = '' } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const hideMaps = useStore((s) => s.me?.hide_maps ?? false);
  const [data, setData] = useState<TravelHistoryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shapes, setShapes] = useState<CountryShape[] | null>();
  const today = useMemo(() => todayIn(viewerZone()), []);

  useEffect(() => {
    let cancelled = false;
    api
      .travelHistory()
      .then((resp) => {
        if (!cancelled) setData(resp);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const rewind = useMemo(
    () => (data && /^\d{4}$/.test(year) ? buildRewind(prepare(data), Number(year), today) : null),
    [data, year, today],
  );
  const cards = useMemo(() => (rewind ? rewindCards(rewind, hideMaps) : []), [rewind, hideMaps]);

  // The outlines are only for the map card, which without them shows the
  // counts and names alone.
  const needsShapes = cards.includes('map');
  useEffect(() => {
    if (!needsShapes) return;
    let cancelled = false;
    fetchShapes()
      .catch(() => null)
      .then((s) => {
        if (!cancelled) setShapes(s);
      });
    return () => {
      cancelled = true;
    };
  }, [needsShapes]);

  // Back to wherever it was opened from; a page opened by its address has
  // nowhere to go back to.
  const inApp = location.key !== 'default';
  const close = useCallback(() => {
    if (inApp) navigate(-1);
    else navigate('/history', { replace: true });
  }, [inApp, navigate]);

  return (
    <Box
      component="main"
      sx={{
        // A definite height, which the card is sized from; a screen too short
        // for the smallest card scrolls.
        height: '100dvh',
        overflowY: 'auto',
        display: 'flex',
        flexDirection: 'column',
        bgcolor: '#05070c',
        color: '#fff',
        pt: 'env(safe-area-inset-top)',
      }}
    >
      <h1 style={visuallyHidden}>Aerly Rewind {year}</h1>
      {rewind ? (
        <Deck rewind={rewind} cards={cards} shapes={shapes} onClose={close} />
      ) : (
        <Box sx={{ flex: 1, display: 'grid', placeContent: 'center', gap: 2, p: 3 }}>
          {!data && !error ? (
            <CircularProgress color="inherit" aria-label="Loading your Rewind" />
          ) : (
            <>
              <Alert severity={error ? 'error' : 'info'}>
                {error ?? 'There are no trips to look back on for this year.'}
              </Alert>
              <Button color="inherit" onClick={close}>
                Close
              </Button>
            </>
          )}
        </Box>
      )}
    </Box>
  );
}
