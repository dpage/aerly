import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Drive vite-plugin-pwa's registration hook from the test: `mock.needRefresh`
// controls whether a waiting worker is reported, `updateServiceWorker` is the
// spy applyUpdate should call, and `onRegisteredSW` captures the callback so we
// can simulate registration completing.
const mock = vi.hoisted(() => ({
  needRefresh: false,
  updateServiceWorker: vi.fn(),
  onRegisteredSW: undefined as
    | undefined
    | ((swUrl: string, registration?: ServiceWorkerRegistration) => void),
}));

vi.mock('virtual:pwa-register/react', () => ({
  useRegisterSW: (opts: {
    onRegisteredSW?: (swUrl: string, registration?: ServiceWorkerRegistration) => void;
  }) => {
    mock.onRegisteredSW = opts.onRegisteredSW;
    return {
      needRefresh: [mock.needRefresh, vi.fn()],
      offlineReady: [false, vi.fn()],
      updateServiceWorker: mock.updateServiceWorker,
    };
  },
}));

import {
  UPDATE_FALLBACK_MS,
  useInstallPrompt,
  useOnlineStatus,
  useServiceWorkerUpdate,
} from './pwa';
import { setMatchMedia } from './test/setup';

const ORIGINAL_UA = navigator.userAgent;
function setUserAgent(ua: string): void {
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value: ua });
}

beforeEach(() => {
  mock.needRefresh = false;
  mock.updateServiceWorker.mockReset();
  mock.onRegisteredSW = undefined;
});

describe('useServiceWorkerUpdate', () => {
  let reload: ReturnType<typeof vi.fn>;
  const origLocation = window.location;

  beforeEach(() => {
    reload = vi.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...origLocation, reload },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(window, 'location', { configurable: true, value: origLocation });
    // jsdom has no navigator.serviceWorker; drop any stand-in a test added.
    delete (navigator as { serviceWorker?: unknown }).serviceWorker;
  });

  /** A registration whose update check resolves (or rejects) on demand. */
  function fakeRegistration(opts: { updateFails?: boolean } = {}) {
    return {
      update: vi.fn(() =>
        opts.updateFails ? Promise.reject(new Error('offline')) : Promise.resolve(),
      ),
      unregister: vi.fn(() => Promise.resolve(true)),
    };
  }

  function register(registration: ReturnType<typeof fakeRegistration> | undefined) {
    act(() =>
      mock.onRegisteredSW?.('/sw.js', registration as unknown as ServiceWorkerRegistration),
    );
  }

  it('activates a waiting worker on the first click and reloads when it takes over', () => {
    const container = new EventTarget();
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: container });
    mock.needRefresh = true;
    const registration = fakeRegistration();
    const { result } = renderHook(() => useServiceWorkerUpdate());
    register(registration);

    expect(result.current.updateAvailable).toBe(true);
    act(() => result.current.applyUpdate());

    expect(result.current.updating).toBe(true);
    expect(mock.updateServiceWorker).toHaveBeenCalledTimes(1);
    expect(mock.updateServiceWorker).toHaveBeenCalledWith(true);
    // A waiting worker needs no fresh update check.
    expect(registration.update).not.toHaveBeenCalled();

    // The new worker takes control: reload onto it, even on a page that had
    // no controller at registration (pwa-register skips its reload there).
    act(() => {
      container.dispatchEvent(new Event('controllerchange'));
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('leaves the reload to pwa-register on a controlled page and cancels the fallback', async () => {
    vi.useFakeTimers();
    const container = Object.assign(new EventTarget(), { controller: {} });
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: container });
    mock.needRefresh = true;
    const registration = fakeRegistration();
    const { result } = renderHook(() => useServiceWorkerUpdate());
    register(registration);

    act(() => result.current.applyUpdate());
    expect(mock.updateServiceWorker).toHaveBeenCalledWith(true);

    // pwa-register's own `controlling` listener reloads this page, so a second
    // reload here would be redundant.
    act(() => {
      container.dispatchEvent(new Event('controllerchange'));
    });
    expect(reload).not.toHaveBeenCalled();

    // The takeover happened, so the deadline no longer unregisters anything.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UPDATE_FALLBACK_MS);
    });
    expect(registration.unregister).not.toHaveBeenCalled();
  });

  it('runs the fallback once when the update check fails after the deadline', async () => {
    vi.useFakeTimers();
    let failUpdate: (err: Error) => void = () => {};
    const registration = fakeRegistration();
    registration.update.mockImplementation(
      () => new Promise<void>((_resolve, reject) => (failUpdate = reject)),
    );
    const { result } = renderHook(() => useServiceWorkerUpdate());
    register(registration);

    act(() => result.current.applyUpdate());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UPDATE_FALLBACK_MS);
    });
    expect(registration.unregister).toHaveBeenCalledTimes(1);

    await act(async () => {
      failUpdate(new Error('offline'));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(registration.unregister).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('fetches the new worker as soon as the version poll reports a newer build', () => {
    const registration = fakeRegistration();
    const { rerender } = renderHook(({ newer }) => useServiceWorkerUpdate(newer), {
      initialProps: { newer: false },
    });
    register(registration);
    expect(registration.update).not.toHaveBeenCalled();

    rerender({ newer: true });
    expect(registration.update).toHaveBeenCalledTimes(1);
  });

  it('fetches the new worker on registration when the poll got there first', () => {
    const registration = fakeRegistration();
    renderHook(() => useServiceWorkerUpdate(true));
    register(registration);
    expect(registration.update).toHaveBeenCalledTimes(1);
  });

  it('waits for the worker to install after one click, then activates it', () => {
    vi.useFakeTimers();
    const registration = fakeRegistration();
    const { result, rerender } = renderHook(() => useServiceWorkerUpdate(true));
    register(registration);
    registration.update.mockClear();

    // The version poll opened the prompt, but no worker is waiting yet.
    expect(result.current.updateAvailable).toBe(false);
    act(() => result.current.applyUpdate());
    expect(result.current.updating).toBe(true);
    expect(registration.update).toHaveBeenCalledTimes(1);
    expect(mock.updateServiceWorker).not.toHaveBeenCalled();

    // Further clicks while updating do nothing (the button is disabled too).
    act(() => result.current.applyUpdate());
    expect(registration.update).toHaveBeenCalledTimes(1);

    // The worker finishes installing and pwa-register flips needRefresh.
    mock.needRefresh = true;
    rerender();
    expect(mock.updateServiceWorker).toHaveBeenCalledTimes(1);
    expect(mock.updateServiceWorker).toHaveBeenCalledWith(true);
    // A later render doesn't activate it twice.
    rerender();
    expect(mock.updateServiceWorker).toHaveBeenCalledTimes(1);
    expect(registration.unregister).not.toHaveBeenCalled();
  });

  it('unregisters and reloads from the network when no worker installs in time', async () => {
    vi.useFakeTimers();
    const registration = fakeRegistration();
    const { result } = renderHook(() => useServiceWorkerUpdate(true));
    register(registration);

    act(() => result.current.applyUpdate());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UPDATE_FALLBACK_MS - 1);
    });
    expect(registration.unregister).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(registration.unregister).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(mock.updateServiceWorker).not.toHaveBeenCalled();
  });

  it('falls back straight away when the update check fails', async () => {
    vi.useFakeTimers();
    const registration = fakeRegistration({ updateFails: true });
    const { result } = renderHook(() => useServiceWorkerUpdate());
    register(registration);

    await act(async () => {
      result.current.applyUpdate();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(registration.unregister).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);

    // The deadline was cancelled, so it doesn't unregister a second time.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UPDATE_FALLBACK_MS);
    });
    expect(registration.unregister).toHaveBeenCalledTimes(1);
  });

  it('still reloads when unregistering fails', async () => {
    vi.useFakeTimers();
    const registration = fakeRegistration({ updateFails: true });
    registration.unregister.mockRejectedValue(new Error('nope'));
    const { result } = renderHook(() => useServiceWorkerUpdate());
    register(registration);

    await act(async () => {
      result.current.applyUpdate();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('drops a pending fallback on unmount', async () => {
    vi.useFakeTimers();
    const registration = fakeRegistration();
    const { result, unmount } = renderHook(() => useServiceWorkerUpdate());
    register(registration);

    act(() => result.current.applyUpdate());
    unmount();
    await vi.advanceTimersByTimeAsync(UPDATE_FALLBACK_MS);
    expect(registration.unregister).not.toHaveBeenCalled();
  });

  it('polls the registration for a newer worker on a slow interval', () => {
    vi.useFakeTimers();
    const registration = fakeRegistration();
    renderHook(() => useServiceWorkerUpdate());
    register(registration);

    act(() => vi.advanceTimersByTime(5 * 60 * 1000));
    expect(registration.update).toHaveBeenCalledTimes(1);
  });

  it('replaces the poll timer when registration happens again', () => {
    vi.useFakeTimers();
    const first = fakeRegistration();
    const second = fakeRegistration();
    renderHook(() => useServiceWorkerUpdate());

    register(first);
    // A second registration (HMR / remount) must clear the first poller so
    // only the latest registration is polled.
    register(second);

    act(() => vi.advanceTimersByTime(5 * 60 * 1000));
    expect(first.update).not.toHaveBeenCalled();
    expect(second.update).toHaveBeenCalledTimes(1);
  });

  it('ignores a null registration and falls back to a reload when unsupported', () => {
    const { result } = renderHook(() => useServiceWorkerUpdate(true));
    // A browser without service-worker support registers nothing.
    register(undefined);

    act(() => result.current.applyUpdate());
    expect(reload).toHaveBeenCalled();
    expect(result.current.updating).toBe(false);
    expect(mock.updateServiceWorker).not.toHaveBeenCalled();
  });
});

describe('useInstallPrompt', () => {
  afterEach(() => {
    setUserAgent(ORIGINAL_UA);
    setMatchMedia(false);
  });

  it('captures the native prompt and triggers it on apply', () => {
    const { result } = renderHook(() => useInstallPrompt());
    expect(result.current.canInstall).toBe(false);

    const prompt = vi.fn().mockResolvedValue(undefined);
    const event = Object.assign(new Event('beforeinstallprompt'), { prompt });
    act(() => {
      window.dispatchEvent(event);
    });
    expect(result.current.canInstall).toBe(true);

    act(() => result.current.promptInstall());
    expect(prompt).toHaveBeenCalled();
    // The event is single-use, so the button hides afterwards.
    expect(result.current.canInstall).toBe(false);
    // A second apply with nothing captured is a safe no-op.
    act(() => result.current.promptInstall());
  });

  it('hides the prompt once the app reports it was installed', () => {
    const { result } = renderHook(() => useInstallPrompt());
    const event = Object.assign(new Event('beforeinstallprompt'), {
      prompt: vi.fn().mockResolvedValue(undefined),
    });
    act(() => {
      window.dispatchEvent(event);
    });
    expect(result.current.canInstall).toBe(true);

    act(() => {
      window.dispatchEvent(new Event('appinstalled'));
    });
    expect(result.current.canInstall).toBe(false);
  });

  it('shows the manual hint on iOS where there is no install API', () => {
    setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari');
    const { result } = renderHook(() => useInstallPrompt());
    expect(result.current.iosHint).toBe(true);
    expect(result.current.canInstall).toBe(false);
  });

  it('offers nothing when already installed (standalone)', () => {
    setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari');
    setMatchMedia(true); // display-mode: standalone
    const { result } = renderHook(() => useInstallPrompt());
    expect(result.current.iosHint).toBe(false);
    expect(result.current.canInstall).toBe(false);
  });
});

describe('useOnlineStatus', () => {
  it('tracks online/offline transitions', () => {
    const { result } = renderHook(() => useOnlineStatus());
    expect(result.current).toBe(true);

    act(() => window.dispatchEvent(new Event('offline')));
    expect(result.current).toBe(false);

    act(() => window.dispatchEvent(new Event('online')));
    expect(result.current).toBe(true);
  });
});
