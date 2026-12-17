import type { StateCreator } from 'zustand';

import { api, ApiError } from '../api/client';
import type {
  AddTripMemberInput,
  CreateTripInput,
  MergeTripResult,
  NotifySharesInput,
  Plan,
  ShareByEmailTripInput,
  TagSuggestion,
  Trip,
  UpdateTripInput,
} from '../api/types';
import { errorMessage } from './helpers';
import type { StoreState } from './store';

/** State + actions owning the trip list and the currently-open trip.
 *
 * Wave 0b: actions are typed and wired to the client (fetch + set), but kept
 * deliberately thin. Wave 1F (trip list + timeline) fleshes out grouping,
 * optimistic updates, and SSE reconciliation. Leaving bodies as straight
 * "fetch then set" keeps the data flow demonstrable without pre-empting those
 * decisions. */
export interface TripsSlice {
  trips: Trip[];
  /** The trip open in the detail view, with its plans loaded. */
  currentTrip: (Trip & { plans: Plan[] }) | null;
  /** Load state of the open trip: 'loading' while fetching, 'loaded' once
   * present, 'error' when it couldn't be fetched (offline and not cached, or
   * gone). Drives the detail view's clean fallback instead of a stuck spinner. */
  currentTripStatus: 'loading' | 'loaded' | 'error';
  tripsLoading: boolean;
  tagSuggestions: TagSuggestion[];
  /** How many live trip.updated / plan.updated / plan.deleted events, and
   * plan_part.updated events that moved a part's times (see livePartTimes),
   * have arrived per trip id since load. Views that cache a trip's plans themselves
   * (the trip calendar) refetch a trip when its count moves. */
  tripRevisions: Record<number, number>;

  listTrips: () => Promise<void>;
  loadTrip: (id: number) => Promise<void>;
  clearCurrentTrip: () => void;
  createTrip: (input: CreateTripInput) => Promise<Trip | undefined>;
  updateTrip: (id: number, patch: UpdateTripInput) => Promise<void>;
  deleteTrip: (id: number) => Promise<void>;
  /** Move every plan in trip `id` into `toTripId`, deleting the emptied
   * source when `deleteSource` is set (issue #175). */
  mergeTrip: (id: number, toTripId: number, deleteSource: boolean) => Promise<MergeTripResult>;
  addTripMember: (tripId: number, input: AddTripMemberInput) => Promise<void>;
  removeTripMember: (tripId: number, userId: number) => Promise<void>;
  addTripPassenger: (tripId: number, userId: number) => Promise<void>;
  removeTripPassenger: (tripId: number, userId: number) => Promise<void>;
  setTripTags: (tripId: number, labels: string[]) => Promise<void>;
  suggestTags: (q: string) => Promise<void>;
  /** Record a live change to a trip or its plans (bumps tripRevisions). */
  noteTripChanged: (id: number) => void;
  setTripShareAllFriends: (tripId: number, role: 'viewer' | 'editor' | null) => Promise<void>;
  shareTripByEmail: (tripId: number, input: ShareByEmailTripInput) => Promise<void>;
  notifyTripShares: (tripId: number, input: NotifySharesInput) => Promise<void>;
}

export const createTripsSlice: StateCreator<StoreState, [], [], TripsSlice> = (set, get) => {
  // Monotonic token guarding loadTrip against out-of-order responses: each call
  // claims the next token, and only the most recent one (or a clear, which bumps
  // it) is allowed to write currentTrip. Without this, navigating A→B — or an
  // SSE-driven reload racing a navigation — could let A's slower response
  // clobber B.
  let loadSeq = 0;
  return {
    trips: [],
    currentTrip: null,
    currentTripStatus: 'loading',
    tripsLoading: false,
    tagSuggestions: [],
    tripRevisions: {},

    noteTripChanged(id) {
      set((s) => ({ tripRevisions: { ...s.tripRevisions, [id]: (s.tripRevisions[id] ?? 0) + 1 } }));
    },

    async listTrips() {
      set({ tripsLoading: true });
      try {
        const trips = await api.listTrips();
        set({ trips, tripsLoading: false });
        // Warm the offline cache with each trip's detail so the timelines are
        // readable offline, not just the list.
        prefetchTripsForOffline(trips);
      } catch (err) {
        set({ error: errorMessage(err), tripsLoading: false });
      }
    },

    async loadTrip(id) {
      const seq = ++loadSeq;
      set({ currentTripStatus: 'loading' });
      try {
        const currentTrip = await api.getTrip(id);
        if (seq !== loadSeq) return; // a newer load (or a clear) superseded this one
        set({ currentTrip, currentTripStatus: 'loaded' });
      } catch (err) {
        if (seq !== loadSeq) return;
        // A 404 means the trip is gone — typically because it was just deleted
        // and a live event (or this navigation) raced the deletion. Clear it
        // silently rather than alarming the user with a "not found".
        if (err instanceof ApiError && err.status === 404) {
          set((s) => (s.currentTrip?.id === id ? { currentTrip: null } : {}));
          set({ currentTripStatus: 'error' });
          return;
        }
        // Surface a toast only when online; offline the in-page message and the
        // offline banner already explain it, without a noisy "failed to fetch".
        if (typeof navigator === 'undefined' || navigator.onLine) {
          set({ error: errorMessage(err) });
        }
        set({ currentTripStatus: 'error' });
      }
    },

    clearCurrentTrip() {
      loadSeq++; // invalidate any in-flight loadTrip so it can't repopulate after clear
      set({ currentTrip: null, currentTripStatus: 'loading' });
    },

    async createTrip(input) {
      try {
        const trip = await api.createTrip(input);
        set((s) => ({ trips: [...s.trips, trip] }));
        return trip;
      } catch (err) {
        set({ error: errorMessage(err) });
        return undefined;
      }
    },

    async updateTrip(id, patch) {
      const updated = await api.updateTrip(id, patch);
      set((s) => ({
        trips: s.trips.map((t) => (t.id === id ? updated : t)),
        currentTrip:
          s.currentTrip?.id === id ? { ...updated, plans: s.currentTrip.plans } : s.currentTrip,
      }));
    },

    async deleteTrip(id) {
      await api.deleteTrip(id);
      set((s) => ({
        trips: s.trips.filter((t) => t.id !== id),
        currentTrip: s.currentTrip?.id === id ? null : s.currentTrip,
      }));
    },

    async mergeTrip(id, toTripId, deleteSource) {
      const result = await api.mergeTrip(id, { trip_id: toTripId, delete_source: deleteSource });
      if (result.source_deleted) {
        set((s) => ({
          trips: s.trips.filter((t) => t.id !== id),
          currentTrip: s.currentTrip?.id === id ? null : s.currentTrip,
        }));
      }
      return result;
    },

    async addTripMember(tripId, input) {
      const updated = await api.addTripMember(tripId, input);
      set((s) => ({ trips: s.trips.map((t) => (t.id === tripId ? updated : t)) }));
    },

    async removeTripMember(tripId, userId) {
      await api.removeTripMember(tripId, userId);
      // TODO(1F): reconcile membership in-place; for now refetch the trip.
      await get().loadTrip(tripId);
    },

    async addTripPassenger(tripId, userId) {
      await api.addTripPassenger(tripId, userId);
      // The passenger joins every plan + the membership; refetch so the open
      // trip's members, passenger list, and per-plan passengers all reflect it.
      await get().loadTrip(tripId);
    },

    async removeTripPassenger(tripId, userId) {
      await api.removeTripPassenger(tripId, userId);
      await get().loadTrip(tripId);
    },

    async setTripTags(tripId, labels) {
      const updated = await api.setTripTags(tripId, labels);
      set((s) => ({ trips: s.trips.map((t) => (t.id === tripId ? updated : t)) }));
    },

    async suggestTags(q) {
      try {
        const tagSuggestions = await api.suggestTags(q);
        set({ tagSuggestions });
      } catch {
        // Non-fatal: autocomplete is best-effort.
      }
    },

    async setTripShareAllFriends(tripId, role) {
      const updated = await api.setTripShareAllFriends(tripId, role);
      set((s) => ({ trips: s.trips.map((t) => (t.id === tripId ? updated : t)) }));
    },

    async shareTripByEmail(tripId, input) {
      await api.shareTripByEmail(tripId, input);
      // The share may have matched an existing user (added as a member), so
      // refetch the open trip to reflect any new member/passenger.
      await get().loadTrip(tripId);
    },

    async notifyTripShares(tripId, input) {
      await api.notifyTripShares(tripId, input);
    },
  };
};

/** Warm the offline cache: when a service worker controls the page and we're
 * online, fetch each trip's detail in the background so the runtime cache holds
 * it for offline viewing. Fire-and-forget; failures are ignored (a trip that
 * fails to prefetch simply isn't available offline). */
function prefetchTripsForOffline(trips: Trip[]): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator) || !navigator.onLine) {
    return;
  }
  for (const t of trips) {
    void api.getTrip(t.id).catch(() => {});
  }
}
