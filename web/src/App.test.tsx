import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const h = vi.hoisted(() => {
  return {
    connectSSE: vi.fn(
      (_handlers: {
        onPlanPart: (p: unknown) => void;
        onTrip?: (id: number) => void;
        onPlan?: (tripId: number) => void;
        onNotifications: (n: unknown) => void;
      }) => vi.fn(),
    ),
    api: {
      acceptFriendToken: vi.fn(),
    },
    state: {
      auth: 'loading' as 'loading' | 'anonymous' | 'authenticated',
      error: null as string | null,
      notice: null as { message: string; severity: 'success' | 'info' } | null,
      currentTrip: null as { id: number } | null,
      init: vi.fn(),
      setError: vi.fn(),
      setNotice: vi.fn(),
      refreshNotifications: vi.fn(),
      refreshFriendships: vi.fn(),
      refreshUsers: vi.fn(),
      applyPlanPartUpdate: vi.fn(),
      loadTrip: vi.fn(),
      listTrips: vi.fn(),
      loadTracker: vi.fn(),
      noteTripChanged: vi.fn(),
      applyNotificationsUpdate: vi.fn(),
      users: [] as Array<{ id: number; name: string }>,
      updateAvailable: false,
    },
    // When set, the service worker "registers" with this registration.
    swRegistration: undefined as undefined | { update: () => Promise<void> },
  };
});
const connectSSE = h.connectSSE;
const state = h.state;

vi.mock('./sse', () => ({ connectSSE: h.connectSSE }));
vi.mock('./api/client', () => ({ api: h.api, ApiError: class {} }));
// The real update hook polls /api/version; here we drive its result directly so
// we can assert the refresh snackbar without timers or network.
vi.mock('./version', () => ({
  UI_COMMIT: 'test-ui-commit',
  useUpdateAvailable: () => h.state.updateAvailable,
}));
// Report a service-worker registration only when a test supplies one, so the
// rest see the stub's "no service worker" behaviour.
vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: (opts: {
    onRegisteredSW?: (url: string, r?: ServiceWorkerRegistration) => void;
  }) => {
    if (h.swRegistration) {
      opts.onRegisteredSW?.('/sw.js', h.swRegistration as unknown as ServiceWorkerRegistration);
    }
    return {
      needRefresh: [false, vi.fn()],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: vi.fn(),
    };
  },
}));
// The authenticated `/` route renders Layout → TripList. Mock the chrome to a
// plain Outlet so the routed page shows through, and stub the pages.
vi.mock('./components/Layout', async () => {
  const { Outlet } = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    default: () => (
      <div>
        LAYOUT
        <Outlet />
      </div>
    ),
  };
});
vi.mock('./pages/TripList', () => ({ default: () => <div>TRIP_LIST</div> }));
vi.mock('./pages/TripDetail', () => ({ default: () => <div>TRIP_DETAIL</div> }));
vi.mock('./pages/TripTimeline', () => ({ default: () => <div>TRIP_TIMELINE</div> }));
vi.mock('./pages/TripMap', () => ({ default: () => <div>TRIP_MAP</div> }));
vi.mock('./pages/TripExplore', () => ({ default: () => <div>TRIP_EXPLORE</div> }));
vi.mock('./pages/Tracker', () => ({ default: () => <div>TRACKER</div> }));
vi.mock('./pages/TravelHistory', () => ({ default: () => <div>TRAVEL_HISTORY</div> }));
vi.mock('./pages/Rewind', () => ({ default: () => <div>REWIND</div> }));
vi.mock('./components/Login', () => ({ default: () => <div>LOGIN</div> }));
vi.mock('./components/PrivacyPolicy', () => ({ default: () => <div>PRIVACY_POLICY</div> }));
vi.mock('./components/TermsOfService', () => ({ default: () => <div>TERMS_OF_SERVICE</div> }));
vi.mock('./state/store', () => {
  const useStore = (sel: (s: typeof h.state) => unknown) => sel(h.state);
  // App's defensive onTrip/onPlan SSE handlers read useStore.getState().
  useStore.getState = () => h.state;
  return { useStore };
});

import App from './App';

beforeEach(() => {
  vi.clearAllMocks();
  state.auth = 'loading';
  state.error = null;
  state.notice = null;
  state.users = [];
  state.updateAvailable = false;
  window.history.pushState({}, '', '/');
});

describe('App', () => {
  it('shows a spinner while loading and calls init', () => {
    state.auth = 'loading';
    render(<App />);
    expect(document.querySelector('.MuiCircularProgress-root')).toBeTruthy();
    expect(state.init).toHaveBeenCalled();
  });

  it('renders Login when anonymous', () => {
    state.auth = 'anonymous';
    render(<App />);
    expect(screen.getByText('LOGIN')).toBeInTheDocument();
    expect(connectSSE).not.toHaveBeenCalled();
  });

  it('renders the trip list home and wires SSE when authenticated', () => {
    state.auth = 'authenticated';
    render(<App />);
    expect(screen.getByText('TRIP_LIST')).toBeInTheDocument();
    expect(connectSSE).toHaveBeenCalledTimes(1);
    const handlers = connectSSE.mock.calls[0][0];
    // plan_part.updated → applyPlanPartUpdate folds the live part into the
    // tracker list and the open trip's timeline.
    handlers.onPlanPart({ plan_part_id: 7 });
    expect(state.applyPlanPartUpdate).toHaveBeenCalledWith({ plan_part_id: 7 });
    handlers.onNotifications({ friend_requests_pending: 2 });
    expect(state.applyNotificationsUpdate).toHaveBeenCalledWith({ friend_requests_pending: 2 });
    // notifications.updated fires on any friendship state change for the
    // viewer — the friend list and the cached user records have to be
    // refreshed so newly-accepted friends show up in the share/passenger
    // pickers and the friends dialog (instead of "User #N").
    expect(state.refreshFriendships).toHaveBeenCalled();
    expect(state.refreshUsers).toHaveBeenCalled();
  });

  it('onTrip/onPlan always re-list trips, refetch the open trip when it matches, and onPlan refreshes the tracker', () => {
    state.auth = 'authenticated';
    state.currentTrip = { id: 5 };
    render(<App />);
    const handlers = connectSSE.mock.calls[0][0];
    // Every trip event re-lists trips so a brand-new ingested trip appears
    // without a manual refresh — even when it's not the open one.
    handlers.onTrip!(5);
    expect(state.noteTripChanged).toHaveBeenCalledWith(5);
    expect(state.listTrips).toHaveBeenCalled();
    expect(state.loadTrip).toHaveBeenCalledWith(5);
    state.loadTrip.mockClear();
    state.listTrips.mockClear();
    handlers.onTrip!(99);
    expect(state.listTrips).toHaveBeenCalled(); // still re-lists
    expect(state.loadTrip).not.toHaveBeenCalled(); // but doesn't refetch a non-open trip
    // onPlan re-lists, refetches the open trip when it matches, and always
    // refreshes the tracker.
    state.listTrips.mockClear();
    state.noteTripChanged.mockClear();
    handlers.onPlan!(5);
    expect(state.noteTripChanged).toHaveBeenCalledWith(5);
    expect(state.listTrips).toHaveBeenCalled();
    expect(state.loadTrip).toHaveBeenCalledWith(5);
    expect(state.loadTracker).toHaveBeenCalled();
  });

  it('shows the update snackbar and reloads on Refresh when a newer build is live', async () => {
    state.auth = 'authenticated';
    state.updateAvailable = true;
    const reload = vi.fn();
    const orig = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: {
        href: orig.href,
        origin: orig.origin,
        pathname: '/',
        search: '',
        hash: '',
        assign: vi.fn(),
        replace: vi.fn(),
        reload,
      },
    });
    try {
      render(<App />);
      expect(screen.getByText('A new version of Aerly is available.')).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: /refresh/i }));
      expect(reload).toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: orig });
    }
  });

  it('shows Updating… on a disabled button whilst the new worker installs', async () => {
    state.auth = 'authenticated';
    state.updateAvailable = true;
    // The update check never settles, so the button stays in its waiting state.
    h.swRegistration = { update: vi.fn(() => new Promise<void>(() => {})) };
    try {
      render(<App />);
      await userEvent.click(screen.getByRole('button', { name: /refresh/i }));
      const button = screen.getByRole('button', { name: /updating/i });
      expect(button).toBeDisabled();
      expect(screen.getByRole('progressbar')).toBeInTheDocument();
    } finally {
      h.swRegistration = undefined;
    }
  });

  it('does not show the update snackbar when no newer build is reported', () => {
    state.auth = 'authenticated';
    state.updateAvailable = false;
    render(<App />);
    expect(screen.queryByText('A new version of Aerly is available.')).not.toBeInTheDocument();
  });

  it('renders the success-notice snackbar and clears it via the close button', async () => {
    state.auth = 'anonymous';
    state.notice = { message: 'cheer', severity: 'success' };
    render(<App />);
    expect(screen.getByText('cheer')).toBeInTheDocument();
    // Two MUI Snackbars are mounted (error + notice); pick the close button
    // that lives inside the Alert wrapping our notice text.
    const noticeAlert = screen.getByText('cheer').closest('.MuiAlert-root');
    expect(noticeAlert).not.toBeNull();
    const closeBtn = noticeAlert!.querySelector('button[aria-label="Close"]') as HTMLElement;
    expect(closeBtn).not.toBeNull();
    await userEvent.click(closeBtn);
    expect(state.setNotice).toHaveBeenCalledWith(null);
  });

  it('Snackbar onClose fires setNotice(null) on autohide timeout', async () => {
    vi.useFakeTimers();
    state.auth = 'anonymous';
    state.notice = { message: 'temp', severity: 'info' };
    render(<App />);
    await act(async () => {
      vi.advanceTimersByTime(6500);
    });
    vi.useRealTimers();
    expect(state.setNotice).toHaveBeenCalledWith(null);
  });

  it('shows an error snackbar and clears it via the Alert close button', async () => {
    state.auth = 'anonymous';
    state.error = 'boom';
    render(<App />);
    expect(screen.getByText('boom')).toBeInTheDocument();
    const closeBtn = screen.getByRole('button', { name: /close/i });
    await userEvent.click(closeBtn);
    expect(state.setError).toHaveBeenCalledWith(null);
  });

  it('suppresses connectivity-error toasts even when nominally online', () => {
    // navigator.onLine reads true (jsdom default), but the message is a network
    // failure — e.g. a request that rejected just as the device reconnected.
    state.auth = 'authenticated';
    state.error = 'FetchEvent.respondWith received an error: no-response';
    render(<App />);
    expect(screen.queryByText(/respondWith received an error/i)).not.toBeInTheDocument();
  });

  it('suppresses and clears error toasts while offline', () => {
    const originalOnLine = navigator.onLine;
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    try {
      state.auth = 'authenticated';
      state.error = 'Failed to fetch';
      render(<App />);
      // The transient error toast is hidden behind the persistent offline banner…
      expect(screen.queryByText('Failed to fetch')).not.toBeInTheDocument();
      // …and the pending error is cleared so it won't resurface on reconnect.
      expect(state.setError).toHaveBeenCalledWith(null);
    } finally {
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: originalOnLine });
    }
  });

  it('renders the travel history page at /history', async () => {
    window.history.pushState({}, '', '/history');
    state.auth = 'authenticated';
    render(<App />);
    expect(await screen.findByText('TRAVEL_HISTORY')).toBeInTheDocument();
  });

  it('renders a Rewind full screen at /history/rewind/:year', async () => {
    window.history.pushState({}, '', '/history/rewind/2026');
    state.auth = 'authenticated';
    render(<App />);
    expect(await screen.findByText('REWIND')).toBeInTheDocument();
    expect(screen.queryByText('LAYOUT')).toBeNull();
  });

  it('renders PrivacyPolicy at /privacy without waiting for auth', () => {
    window.history.pushState({}, '', '/privacy');
    state.auth = 'loading';
    render(<App />);
    expect(screen.getByText('PRIVACY_POLICY')).toBeInTheDocument();
    expect(document.querySelector('.MuiCircularProgress-root')).toBeNull();
  });

  it('renders TermsOfService at /terms without waiting for auth', () => {
    window.history.pushState({}, '', '/terms');
    state.auth = 'loading';
    render(<App />);
    expect(screen.getByText('TERMS_OF_SERVICE')).toBeInTheDocument();
    expect(document.querySelector('.MuiCircularProgress-root')).toBeNull();
  });

  it('renders PrivacyPolicy at /privacy even when authenticated', () => {
    window.history.pushState({}, '', '/privacy');
    state.auth = 'authenticated';
    render(<App />);
    expect(screen.getByText('PRIVACY_POLICY')).toBeInTheDocument();
    expect(screen.queryByText('TRIP_LIST')).not.toBeInTheDocument();
  });

  it('renders TermsOfService at /terms even when authenticated', () => {
    window.history.pushState({}, '', '/terms');
    state.auth = 'authenticated';
    render(<App />);
    expect(screen.getByText('TERMS_OF_SERVICE')).toBeInTheDocument();
    expect(screen.queryByText('TRIP_LIST')).not.toBeInTheDocument();
  });

  it('Snackbar onClose fires setError(null) on autohide timeout', async () => {
    vi.useFakeTimers();
    state.auth = 'anonymous';
    state.error = 'temp';
    render(<App />);
    await act(async () => {
      // MUI Snackbar autoHideDuration is 6000ms; advance past it.
      vi.advanceTimersByTime(6500);
    });
    vi.useRealTimers();
    expect(state.setError).toHaveBeenCalledWith(null);
  });
});

describe('friend-accept token bootstrap', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  it('does not POST while anonymous; preserves the token in URL', async () => {
    state.auth = 'anonymous';
    window.history.pushState({}, '', '/?friend_accept=tok1');
    render(<App />);
    expect(h.api.acceptFriendToken).not.toHaveBeenCalled();
    expect(window.location.search).toBe('?friend_accept=tok1');
  });

  it('POSTs and shows a success notice when authenticated', async () => {
    h.api.acceptFriendToken.mockResolvedValueOnce({
      friendship: { friend_id: 9, status: 'accepted', direction: '', requested_at: '' },
    });
    state.auth = 'authenticated';
    state.users = [{ id: 9, name: 'Alice' }];
    window.history.pushState({}, '', '/?friend_accept=tokA');
    render(<App />);
    await new Promise((r) => setTimeout(r, 0));
    expect(h.api.acceptFriendToken).toHaveBeenCalledWith('tokA');
    expect(state.setNotice).toHaveBeenCalledWith({
      message: "You're now friends with Alice.",
      severity: 'success',
    });
    expect(window.location.search).toBe('');
    expect(state.refreshNotifications).toHaveBeenCalled();
  });

  it('shows an info notice when the request was already accepted', async () => {
    h.api.acceptFriendToken.mockResolvedValueOnce({ already: true });
    state.auth = 'authenticated';
    window.history.pushState({}, '', '/?friend_accept=tokB');
    render(<App />);
    await new Promise((r) => setTimeout(r, 0));
    expect(state.setNotice).toHaveBeenCalledWith({
      message: "You're already friends — nothing to accept.",
      severity: 'info',
    });
  });

  it('surfaces a server error via setError, not setNotice', async () => {
    const err = new Error("this invitation isn't for your account");
    h.api.acceptFriendToken.mockRejectedValueOnce(err);
    state.auth = 'authenticated';
    window.history.pushState({}, '', '/?friend_accept=tokC');
    render(<App />);
    await new Promise((r) => setTimeout(r, 0));
    expect(state.setError).toHaveBeenCalledWith("this invitation isn't for your account");
    expect(state.setNotice).not.toHaveBeenCalled();
  });

  it('falls back to sessionStorage when URL token is absent (post-OAuth)', async () => {
    h.api.acceptFriendToken.mockResolvedValueOnce({ already: true });
    state.auth = 'authenticated';
    window.history.pushState({}, '', '/');
    window.sessionStorage.setItem('aerly.pending_friend_accept', 'stashed-tok');
    render(<App />);
    await new Promise((r) => setTimeout(r, 0));
    expect(h.api.acceptFriendToken).toHaveBeenCalledWith('stashed-tok');
    expect(window.sessionStorage.getItem('aerly.pending_friend_accept')).toBeNull();
  });

  it('uses "them" when accept-token returns a friendship but the friend is unknown', async () => {
    h.api.acceptFriendToken.mockResolvedValueOnce({
      friendship: { friend_id: 999, status: 'accepted', direction: '', requested_at: '' },
    });
    state.auth = 'authenticated';
    state.users = []; // friend_id 999 won't resolve
    window.history.pushState({}, '', '/?friend_accept=tokU');
    render(<App />);
    await new Promise((r) => setTimeout(r, 0));
    expect(state.setNotice).toHaveBeenCalledWith({
      message: "You're now friends with them.",
      severity: 'success',
    });
  });

  it('uses "them" when neither friendship nor already is returned', async () => {
    h.api.acceptFriendToken.mockResolvedValueOnce({});
    state.auth = 'authenticated';
    window.history.pushState({}, '', '/?friend_accept=tokE');
    render(<App />);
    await new Promise((r) => setTimeout(r, 0));
    expect(state.setNotice).toHaveBeenCalledWith({
      message: "You're now friends with them.",
      severity: 'success',
    });
  });

  it('falls back to "them" when the friend has no display name', async () => {
    h.api.acceptFriendToken.mockResolvedValueOnce({
      friendship: { friend_id: 11, status: 'accepted', direction: '', requested_at: '' },
    });
    state.auth = 'authenticated';
    state.users = [{ id: 11, name: '   ' }]; // whitespace name → trim() to ''
    window.history.pushState({}, '', '/?friend_accept=tokWS');
    render(<App />);
    await new Promise((r) => setTimeout(r, 0));
    expect(state.setNotice).toHaveBeenCalledWith({
      message: "You're now friends with them.",
      severity: 'success',
    });
  });

  it('stringifies non-Error rejections via setError', async () => {
    h.api.acceptFriendToken.mockRejectedValueOnce('plain-string-failure');
    state.auth = 'authenticated';
    window.history.pushState({}, '', '/?friend_accept=tokS');
    render(<App />);
    await new Promise((r) => setTimeout(r, 0));
    expect(state.setError).toHaveBeenCalledWith('plain-string-failure');
  });

  it('preserves other query params when stripping friend_accept from the URL', async () => {
    h.api.acceptFriendToken.mockResolvedValueOnce({ already: true });
    state.auth = 'authenticated';
    window.history.pushState({}, '', '/?friend_accept=tokQ&foo=bar');
    render(<App />);
    await new Promise((r) => setTimeout(r, 0));
    expect(window.location.search).toBe('?foo=bar');
  });

  it('treats sessionStorage.getItem throws as no token', async () => {
    state.auth = 'authenticated';
    window.history.pushState({}, '', '/');
    const originalStorage = window.sessionStorage;
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      value: {
        getItem: () => {
          throw new Error('blocked');
        },
        setItem: () => {},
        removeItem: () => {},
        clear: () => {},
        key: () => null,
        length: 0,
      },
    });
    try {
      render(<App />);
      await new Promise((r) => setTimeout(r, 0));
      expect(h.api.acceptFriendToken).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, 'sessionStorage', {
        configurable: true,
        value: originalStorage,
      });
    }
  });

  it('silently drops the stash cleanup when sessionStorage.removeItem throws', async () => {
    h.api.acceptFriendToken.mockResolvedValueOnce({ already: true });
    state.auth = 'authenticated';
    window.history.pushState({}, '', '/');
    const originalStorage = window.sessionStorage;
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      value: {
        getItem: () => 'stashed-tok',
        setItem: () => {},
        removeItem: () => {
          throw new Error('blocked');
        },
        clear: () => {},
        key: () => null,
        length: 0,
      },
    });
    try {
      render(<App />);
      await new Promise((r) => setTimeout(r, 0));
      // The accept still ran; the removeItem failure was swallowed.
      expect(h.api.acceptFriendToken).toHaveBeenCalledWith('stashed-tok');
    } finally {
      Object.defineProperty(window, 'sessionStorage', {
        configurable: true,
        value: originalStorage,
      });
    }
  });
});
