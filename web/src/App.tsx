import { lazy, Suspense, useEffect, useMemo, useRef } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  CssBaseline,
  Snackbar,
  ThemeProvider,
} from '@mui/material';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { AdapterDateFns } from '@mui/x-date-pickers/AdapterDateFnsV3';

import { useStore } from './state/store';
import { errorMessage, isNetworkError } from './state/helpers';
import { connectSSE } from './sse';
import { api } from './api/client';
import { UI_COMMIT, useUpdateAvailable } from './version';
import { useServiceWorkerUpdate, useOnlineStatus } from './pwa';
import { createAppTheme, useThemeMode } from './theme';
import Login from './components/Login';
import Layout from './components/Layout';
import InstallPrompt from './components/InstallPrompt';
import PrivacyPolicy from './components/PrivacyPolicy';
import TermsOfService from './components/TermsOfService';
import TripList from './pages/TripList';
import TripDetail from './pages/TripDetail';
import TripTimeline from './pages/TripTimeline';
import TripMap from './pages/TripMap';
import TripExplore from './pages/TripExplore';
import Tracker from './pages/Tracker';

// The travel history page loads in its own chunk: it is visited rarely, and
// bundling it with the rest of the app pushed the main chunk past the service
// worker's 2 MiB precache limit, which fails the production build.
const TravelHistory = lazy(() => import('./pages/TravelHistory'));
const Rewind = lazy(() => import('./pages/Rewind'));

export default function App() {
  const auth = useStore((s) => s.auth);
  const hideMaps = useStore((s) => s.me?.hide_maps ?? false);
  // Explore is off when the user hides it OR the server has no POI resolver
  // (explore_enabled === false). An unspecified capability means available.
  const exploreEnabled = useStore((s) => s.capabilities?.explore_enabled ?? true);
  const hideExplore = useStore((s) => s.me?.hide_explore ?? false) || !exploreEnabled;
  const init = useStore((s) => s.init);
  const error = useStore((s) => s.error);
  const setError = useStore((s) => s.setError);
  const notice = useStore((s) => s.notice);
  const setNotice = useStore((s) => s.setNotice);
  const refreshNotifications = useStore((s) => s.refreshNotifications);
  const refreshFriendships = useStore((s) => s.refreshFriendships);
  const refreshUsers = useStore((s) => s.refreshUsers);
  const applyPlanPartUpdate = useStore((s) => s.applyPlanPartUpdate);
  const loadTrip = useStore((s) => s.loadTrip);
  const listTrips = useStore((s) => s.listTrips);
  const loadTracker = useStore((s) => s.loadTracker);
  const noteTripChanged = useStore((s) => s.noteTripChanged);
  const applyNotificationsUpdate = useStore((s) => s.applyNotificationsUpdate);
  const applyIncomingAlert = useStore((s) => s.applyIncomingAlert);
  const users = useStore((s) => s.users);
  const showAll = useStore((s) => s.showAll);
  const { mode } = useThemeMode();
  const theme = useMemo(() => createAppTheme(mode), [mode]);
  const processedTokenRef = useRef<string | null>(null);

  // Prompt a refresh once a newer build is available. Two independent signals
  // feed the same prompt: the service worker has fetched a new bundle and is
  // waiting to activate (installed PWA / cached browser), or the server reports
  // a newer commit than this loaded UI. Either drives the snackbar. The version
  // poll's verdict also tells the service worker to fetch the new build early,
  // and one Refresh click waits for it to install, then activates it (falling
  // back to a plain reload when there's no service worker).
  const versionUpdate = useUpdateAvailable(auth === 'authenticated', UI_COMMIT);
  const {
    updateAvailable: swUpdate,
    updating,
    applyUpdate,
  } = useServiceWorkerUpdate(versionUpdate);
  const updateAvailable = swUpdate || versionUpdate;
  const online = useOnlineStatus();

  // While offline, suppress the transient error toasts that background fetches
  // raise (the persistent offline banner already explains it) and clear any
  // pending one so a stale error doesn't resurface the moment we reconnect.
  useEffect(() => {
    if (!online) setError(null);
  }, [online, setError]);

  useEffect(() => {
    void init();
  }, [init]);

  useEffect(() => {
    if (auth !== 'authenticated') return;
    return connectSSE(
      {
        // The poller broadcasts plan_part.updated (a TrackerPartDTO) when a
        // tracked part refreshes. Fold it into the open trip's timeline and the
        // tracker convergence list so the shared timeline updates live; a
        // change to its departure or status also bumps the trip's revision,
        // so the trip calendar refetches it.
        onPlanPart: (part) => applyPlanPartUpdate(part),
        // trip.updated / plan.updated / plan.deleted fire after user-driven
        // trip & plan edits AND after an email-ingested booking commits (the
        // backend publishes them, scoped to who can see the trip/plan). Refresh
        // the trips list (so a brand-new auto-created trip appears), the open
        // trip, and the tracker, so the shared view stays live without a manual
        // reload. Both also note the change so the trip calendar refetches that
        // trip's plans: a plan moved out of a trip only sends trip.updated for
        // the trip it left.
        onTrip: (id) => {
          noteTripChanged(id);
          void listTrips();
          const cur = useStore.getState().currentTrip;
          if (cur && cur.id === id) void loadTrip(id);
        },
        onPlan: (tripId) => {
          noteTripChanged(tripId);
          void listTrips();
          const cur = useStore.getState().currentTrip;
          if (cur && cur.id === tripId) void loadTrip(tripId);
          void loadTracker();
        },
        onNotifications: (n) => {
          applyNotificationsUpdate(n);
          // The server fires notifications.updated whenever the viewer's
          // friendship state changes (incoming invite, peer accepts/declines,
          // viewer cancels, etc.). The badge count is one consequence; the
          // friend list and the cached user records need to come along too,
          // or the share/passenger pickers and the friends dialog will keep
          // showing stale "User #N" entries for newly-accepted friends.
          void refreshFriendships();
          void refreshUsers();
        },
        onAlert: (alert) => {
          applyIncomingAlert(alert);
          setNotice({ message: alert.message, severity: 'info' });
        },
      },
      { showAll },
    );
  }, [
    auth,
    applyPlanPartUpdate,
    loadTrip,
    listTrips,
    loadTracker,
    noteTripChanged,
    applyNotificationsUpdate,
    refreshFriendships,
    refreshUsers,
    applyIncomingAlert,
    setNotice,
    showAll,
  ]);

  useEffect(() => {
    if (auth !== 'authenticated') return;
    const params = new URLSearchParams(window.location.search);
    let token = params.get('friend_accept');
    let fromStash = false;
    if (!token) {
      try {
        token = window.sessionStorage.getItem('aerly.pending_friend_accept');
        if (token) fromStash = true;
      } catch {
        token = null;
      }
    }
    if (!token) return;
    if (processedTokenRef.current === token) return;
    processedTokenRef.current = token;
    void (async () => {
      try {
        const r = await api.acceptFriendToken(token);
        if (r.already) {
          setNotice({
            message: "You're already friends — nothing to accept.",
            severity: 'info',
          });
        } else {
          const friend = r.friendship
            ? users.find((u) => u.id === r.friendship!.friend_id)
            : undefined;
          const label = friend?.name?.trim() || 'them';
          setNotice({
            message: `You're now friends with ${label}.`,
            severity: 'success',
          });
        }
        void refreshNotifications();
      } catch (err) {
        setError(errorMessage(err));
      } finally {
        params.delete('friend_accept');
        const qs = params.toString();
        const url = window.location.pathname + (qs ? '?' + qs : '') + window.location.hash;
        window.history.replaceState({}, '', url);
        if (fromStash) {
          try {
            window.sessionStorage.removeItem('aerly.pending_friend_accept');
          } catch {
            /* ignore */
          }
        }
      }
    })();
  }, [auth, users, refreshNotifications, setError, setNotice]);

  // /privacy and /terms render regardless of auth (they're linked from the
  // login page and from emails). Everything else is gated: a spinner while
  // auth is resolving, the Login screen when anonymous, and the routed app
  // chrome once authenticated. The home route (`/`) is the trip list.
  let gated;
  if (auth === 'loading') {
    gated = (
      <Box sx={{ display: 'grid', placeItems: 'center', minHeight: '100vh' }}>
        <CircularProgress />
      </Box>
    );
  } else if (auth === 'anonymous') {
    gated = <Login />;
  } else {
    gated = (
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<TripList scope="mine" />} />
          <Route path="friends" element={<TripList scope="friends" />} />
          <Route path="trips/:id" element={<TripDetail />}>
            <Route index element={<TripTimeline />} />
            {/* Hidden features redirect to the trip timeline if reached by URL. */}
            <Route path="map" element={hideMaps ? <Navigate to=".." replace /> : <TripMap />} />
            <Route
              path="explore"
              element={hideExplore ? <Navigate to=".." replace /> : <TripExplore />}
            />
          </Route>
          <Route path="tracker" element={hideMaps ? <Navigate to="/" replace /> : <Tracker />} />
          <Route
            path="history"
            element={
              <Suspense fallback={null}>
                <TravelHistory />
              </Suspense>
            }
          />
        </Route>
        {/* Outside the Layout: the cards fill the whole screen. */}
        <Route
          path="history/rewind/:year"
          element={
            <Suspense fallback={null}>
              <Rewind />
            </Suspense>
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    );
  }

  const body = (
    <Routes>
      <Route path="/privacy" element={<PrivacyPolicy />} />
      <Route path="/terms" element={<TermsOfService />} />
      <Route path="*" element={gated} />
    </Routes>
  );

  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      <LocalizationProvider dateAdapter={AdapterDateFns}>
        <BrowserRouter>{body}</BrowserRouter>
        {/* Suppress connectivity errors entirely: while offline, and also the
            transient fetch failures that fire right around a reconnect (when
            navigator.onLine already reads "online"). Real app errors still show. */}
        <Snackbar
          open={error !== null && online && !isNetworkError(error)}
          autoHideDuration={6000}
          onClose={() => setError(null)}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
        >
          <Alert severity="error" variant="filled" onClose={() => setError(null)}>
            {error}
          </Alert>
        </Snackbar>
        <Snackbar
          open={notice !== null}
          autoHideDuration={6000}
          onClose={() => setNotice(null)}
          anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
        >
          {notice ? (
            <Alert severity={notice.severity} variant="filled" onClose={() => setNotice(null)}>
              {notice.message}
            </Alert>
          ) : undefined}
        </Snackbar>
        {/* Persistent (no auto-hide) and anchored top-center so it never fights
            the transient error/notice snackbars at the bottom. Offset by the
            iOS status-bar height so the Refresh button isn't hidden behind the
            clock/battery when installed as a PWA. Stays until the user reloads
            onto the new build. */}
        <Snackbar
          open={updateAvailable}
          anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
          sx={{ mt: 'env(safe-area-inset-top)' }}
        >
          <Alert
            severity="info"
            variant="filled"
            action={
              <Button
                color="inherit"
                size="small"
                onClick={applyUpdate}
                disabled={updating}
                startIcon={updating ? <CircularProgress color="inherit" size={14} /> : undefined}
                // MUI greys a disabled button out, which vanishes on the filled
                // Alert; keep the white text, slightly dimmed.
                sx={{ '&.Mui-disabled': { color: 'inherit', opacity: 0.8 } }}
              >
                {updating ? 'Updating…' : 'Refresh'}
              </Button>
            }
          >
            A new version of Aerly is available.
          </Alert>
        </Snackbar>
        {/* Offline notice — bottom-centre. Persistent while offline; cached
            trips and maps stay readable and reconnect refreshes on its own when
            the network returns. */}
        <Snackbar open={!online} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
          <Alert severity="warning" variant="filled">
            You&apos;re offline — showing saved data.
          </Alert>
        </Snackbar>
        <InstallPrompt />
      </LocalizationProvider>
    </ThemeProvider>
  );
}
