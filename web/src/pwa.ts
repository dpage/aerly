// Service-worker registration + offline status for the installable PWA.
//
// vite-plugin-pwa generates the service worker (sw.js) and exposes the
// `virtual:pwa-register/react` hook below. We register with `prompt`
// semantics: when a new build ships, Workbox installs the new worker in the
// background and flips `needRefresh`, which App.tsx surfaces through the
// existing "A new version is available — Refresh" snackbar. Applying the
// update activates the waiting worker and reloads onto the new bundle — the
// same auto-update behaviour the browser already had, now also when installed
// to the home screen.

import { useEffect, useRef, useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';

/** How often an open tab re-checks the server for a newer service worker. */
const UPDATE_POLL_MS = 5 * 60 * 1000;

/** How long Refresh waits for a new worker to install (and take over) before
 * giving up on it, unregistering the service worker and reloading from the
 * network instead. */
export const UPDATE_FALLBACK_MS = 15 * 1000;

export interface ServiceWorkerUpdate {
  /** True once a newer build has been fetched and is waiting to activate. */
  updateAvailable: boolean;
  /** True from a Refresh click until the page reloads onto the new build. */
  updating: boolean;
  /** Activate the new build and reload onto it. When the new worker hasn't
   * installed yet, waits for it, so one click is always enough. */
  applyUpdate: () => void;
}

/** React hook wiring vite-plugin-pwa's registration into a small, testable
 * surface. Registers the worker on mount, polls for updates on a slow
 * interval, and reports when one is ready. `newerBuildDeployed` is the
 * /api/version poll's verdict (version.ts): when it flips to true, the hook
 * asks the browser to fetch the new worker straight away, so it's usually
 * installed before the user clicks Refresh. */
export function useServiceWorkerUpdate(newerBuildDeployed = false): ServiceWorkerUpdate {
  const registrationRef = useRef<ServiceWorkerRegistration | undefined>(undefined);
  const pollTimerRef = useRef<number | undefined>(undefined);
  const fallbackTimerRef = useRef<number | undefined>(undefined);
  const newerBuildRef = useRef(newerBuildDeployed);
  const activatedRef = useRef(false);
  const fallbackStartedRef = useRef(false);
  // Whether a service worker controlled this page when it loaded, which is
  // what pwa-register checks (as Workbox's isUpdate) before reloading itself.
  const [hadController] = useState(() => Boolean(navigator.serviceWorker?.controller));
  const [updating, setUpdating] = useState(false);
  const {
    needRefresh: [needRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_swUrl, registration) {
      registrationRef.current = registration ?? undefined;
      // Drop any prior timer so a re-registration (HMR / remount) can't stack
      // pollers that each fire registration.update().
      if (pollTimerRef.current !== undefined) {
        window.clearInterval(pollTimerRef.current);
        pollTimerRef.current = undefined;
      }
      if (!registration) return;
      // The version poll may have spotted a new build before registration
      // finished; fetch its worker now rather than at the next poll.
      if (newerBuildRef.current) void registration.update().catch(() => {});
      // Long-open tabs (a left-open phone) won't navigate, so poll the server
      // for a fresh worker the way version.ts polls /api/version.
      pollTimerRef.current = window.setInterval(() => void registration.update(), UPDATE_POLL_MS);
    },
  });

  // Fetch the new worker as soon as the server reports a newer build, so it
  // has usually finished installing by the time the user clicks Refresh.
  useEffect(() => {
    newerBuildRef.current = newerBuildDeployed;
    if (newerBuildDeployed) void registrationRef.current?.update().catch(() => {});
  }, [newerBuildDeployed]);

  // Stop polling, and drop any pending fallback, when the hook unmounts.
  useEffect(
    () => () => {
      if (pollTimerRef.current !== undefined) window.clearInterval(pollTimerRef.current);
      if (fallbackTimerRef.current !== undefined) window.clearTimeout(fallbackTimerRef.current);
    },
    [],
  );

  /** Drop the service worker and reload, so the page comes straight from the
   * network: the last resort when a new worker won't install or take over.
   * Runs at most once, whether the deadline or a failed update check gets
   * there first. */
  const reloadWithoutServiceWorker = (registration: ServiceWorkerRegistration) => {
    if (fallbackStartedRef.current) return;
    fallbackStartedRef.current = true;
    window.clearTimeout(fallbackTimerRef.current);
    void registration
      .unregister()
      .catch(() => false)
      .finally(() => window.location.reload());
  };

  // Once Refresh has been clicked and the new worker is installed and
  // waiting, activate it. pwa-register then posts SKIP_WAITING and reloads
  // when the worker takes control, but only on a page that had a controller
  // when it registered; a first visit (claimed by clientsClaim) is left alone,
  // so reload that one here. Either way the takeover means the update worked,
  // so the fallback is no longer needed.
  useEffect(() => {
    if (!updating || !needRefresh || activatedRef.current) return;
    activatedRef.current = true;
    navigator.serviceWorker?.addEventListener(
      'controllerchange',
      () => {
        window.clearTimeout(fallbackTimerRef.current);
        if (!hadController) window.location.reload();
      },
      { once: true },
    );
    void updateServiceWorker(true);
  }, [updating, needRefresh, updateServiceWorker, hadController]);

  const applyUpdate = () => {
    if (updating) return;
    const registration = registrationRef.current;
    if (!registration) {
      // No service worker (unsupported / blocked): fall back to a plain reload.
      window.location.reload();
      return;
    }
    setUpdating(true);
    // Whatever happens next, never leave the user stuck: if the new build
    // hasn't taken over by the deadline, bypass the service worker.
    fallbackTimerRef.current = window.setTimeout(
      () => reloadWithoutServiceWorker(registration),
      UPDATE_FALLBACK_MS,
    );
    if (needRefresh) return; // already waiting: the effect above activates it
    // The server reports a newer build but this worker hasn't fetched it yet.
    // Ask for it; `needRefresh` flips once it installs and the effect above
    // takes over. If the check itself fails, go straight to the fallback.
    registration.update().catch(() => reloadWithoutServiceWorker(registration));
  };

  return { updateAvailable: needRefresh, updating, applyUpdate };
}

/** The non-standard event Chromium fires when a site meets the install
 * criteria. Capturing it lets us defer the prompt to our own button. */
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
}

/** True on iOS/iPadOS, where there's no install API — the user must use
 * Safari's Share → "Add to Home Screen". iPadOS 13+ reports a desktop UA, so we
 * also treat a touch-capable "Macintosh" as iOS. */
function isIos(): boolean {
  const ua = navigator.userAgent;
  return /iphone|ipad|ipod/i.test(ua) || (ua.includes('Macintosh') && 'ontouchend' in document);
}

/** True when already running as an installed app, so we don't offer to install
 * again. */
function isStandalone(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as { standalone?: boolean }).standalone === true
  );
}

export interface InstallPrompt {
  /** Chromium's native install prompt is available (Android/desktop Chrome). */
  canInstall: boolean;
  /** iOS, not yet installed: show the manual "Add to Home Screen" hint. */
  iosHint: boolean;
  /** Trigger the native install prompt; no-op when unavailable. */
  promptInstall: () => void;
}

/** React hook backing the in-app install affordance. On Chromium it captures
 * `beforeinstallprompt` so a button can trigger the native prompt on demand; on
 * iOS (which has no install API) it signals that a manual hint should show.
 * Both are suppressed once the app is installed. */
export function useInstallPrompt(): InstallPrompt {
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);
  const [iosHint, setIosHint] = useState(false);

  useEffect(() => {
    if (isStandalone()) return;
    const onBeforeInstall = (e: Event) => {
      // Stop Chrome's default mini-infobar so our own button drives the prompt.
      e.preventDefault();
      setDeferred(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setDeferred(null);
      setIosHint(false);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    // iOS never fires beforeinstallprompt — decide the hint once on mount.
    setIosHint(isIos());
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const promptInstall = () => {
    if (!deferred) return;
    void deferred.prompt();
    // The event can only be used once; drop it so the button hides afterwards.
    setDeferred(null);
  };

  return { canInstall: deferred !== null, iosHint, promptInstall };
}

/** React hook tracking online/offline transitions so the UI can show an
 * unobtrusive "offline" notice. When the connection returns, the SSE stream
 * reconnects and the network-first caches refresh on their own. */
export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const goOnline = () => setOnline(true);
    const goOffline = () => setOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);
  return online;
}
