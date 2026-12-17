import { describe, it, expect, beforeEach, vi } from 'vitest';

import type { AlertPrefs, FlightAlert, NotificationItem, Plan, Trip } from '../api/types';

vi.mock('../api/client', () => ({
  ApiError: class {},
  api: {
    getAlertPrefs: vi.fn(),
    updateAlertPrefs: vi.fn(),
    optInPlanAlerts: vi.fn(),
    optOutPlanAlerts: vi.fn(),
    setTripReminder: vi.fn(),
    clearTripReminder: vi.fn(),
    setTripNoCheckedBags: vi.fn(),
    setPlanReminder: vi.fn(),
    clearPlanReminder: vi.fn(),
    getTrip: vi.fn(),
    getAlerts: vi.fn(),
    markAlertsRead: vi.fn(),
    deleteAlert: vi.fn(),
    clearAlerts: vi.fn(),
  },
}));

import { api } from '../api/client';
import { useStore } from './store';

const mockApi = api as unknown as Record<string, ReturnType<typeof vi.fn>>;

function prefs(over: Partial<AlertPrefs> = {}): AlertPrefs {
  return { ...over } as AlertPrefs;
}

function tripWithPlans(id: number): Trip & { plans: Plan[] } {
  return {
    id,
    name: 'NYC',
    destination: 'New York',
    my_role: 'owner',
    members: [],
    tags: [],
    created_at: '',
    updated_at: '',
    plans: [],
  } as Trip & { plans: Plan[] };
}

beforeEach(() => {
  vi.clearAllMocks();
  useStore.setState({ alertPrefs: null, currentTrip: null, error: null }, false);
});

describe('loadAlertPrefs', () => {
  it('stores prefs on success', async () => {
    mockApi.getAlertPrefs.mockResolvedValue(prefs({ email_enabled: true } as never));
    await useStore.getState().loadAlertPrefs();
    expect(useStore.getState().alertPrefs).not.toBeNull();
  });

  it('sets error on failure', async () => {
    mockApi.getAlertPrefs.mockRejectedValue(new Error('boom'));
    await useStore.getState().loadAlertPrefs();
    expect(useStore.getState().error).toBe('boom');
  });

  it('stringifies a non-Error rejection', async () => {
    mockApi.getAlertPrefs.mockRejectedValue('strerr');
    await useStore.getState().loadAlertPrefs();
    expect(useStore.getState().error).toBe('strerr');
  });
});

describe('updateAlertPrefs', () => {
  it('stores the updated prefs', async () => {
    mockApi.updateAlertPrefs.mockResolvedValue(prefs({ email_enabled: false } as never));
    await useStore.getState().updateAlertPrefs({ email_enabled: false } as never);
    expect(mockApi.updateAlertPrefs).toHaveBeenCalledWith({ email_enabled: false });
    expect(useStore.getState().alertPrefs).not.toBeNull();
  });
});

describe('optInPlanAlerts', () => {
  it('reloads the open trip after opting in', async () => {
    useStore.setState({ currentTrip: tripWithPlans(7) });
    mockApi.optInPlanAlerts.mockResolvedValue(undefined);
    mockApi.getTrip.mockResolvedValue(tripWithPlans(7));
    await useStore.getState().optInPlanAlerts(3);
    expect(mockApi.optInPlanAlerts).toHaveBeenCalledWith(3);
    expect(mockApi.getTrip).toHaveBeenCalledWith(7);
  });

  it('does not reload when no trip is open', async () => {
    mockApi.optInPlanAlerts.mockResolvedValue(undefined);
    await useStore.getState().optInPlanAlerts(3);
    expect(mockApi.getTrip).not.toHaveBeenCalled();
  });
});

describe('optOutPlanAlerts', () => {
  it('reloads the open trip after opting out', async () => {
    useStore.setState({ currentTrip: tripWithPlans(7) });
    mockApi.optOutPlanAlerts.mockResolvedValue(undefined);
    mockApi.getTrip.mockResolvedValue(tripWithPlans(7));
    await useStore.getState().optOutPlanAlerts(3);
    expect(mockApi.optOutPlanAlerts).toHaveBeenCalledWith(3);
    expect(mockApi.getTrip).toHaveBeenCalledWith(7);
  });
});

describe('reminder opt-in actions', () => {
  beforeEach(() => {
    useStore.setState({ currentTrip: tripWithPlans(7) });
    mockApi.getTrip.mockResolvedValue(tripWithPlans(7));
  });

  it('setTripReminder calls the api and reloads the trip', async () => {
    mockApi.setTripReminder.mockResolvedValue(undefined);
    await useStore.getState().setTripReminder(7, 12);
    expect(mockApi.setTripReminder).toHaveBeenCalledWith(7, 12);
    expect(mockApi.getTrip).toHaveBeenCalledWith(7);
  });

  it('clearTripReminder calls the api and reloads the trip', async () => {
    mockApi.clearTripReminder.mockResolvedValue(undefined);
    await useStore.getState().clearTripReminder(7);
    expect(mockApi.clearTripReminder).toHaveBeenCalledWith(7);
    expect(mockApi.getTrip).toHaveBeenCalledWith(7);
  });

  it('setTripNoCheckedBags forwards the flag and reloads the trip', async () => {
    mockApi.setTripNoCheckedBags.mockResolvedValue(undefined);
    await useStore.getState().setTripNoCheckedBags(7, true);
    expect(mockApi.setTripNoCheckedBags).toHaveBeenCalledWith(7, true);
    expect(mockApi.getTrip).toHaveBeenCalledWith(7);
  });

  it('setPlanReminder forwards enabled + lead and reloads', async () => {
    mockApi.setPlanReminder.mockResolvedValue(undefined);
    await useStore.getState().setPlanReminder(3, false, 6);
    expect(mockApi.setPlanReminder).toHaveBeenCalledWith(3, false, 6);
    expect(mockApi.getTrip).toHaveBeenCalledWith(7);
  });

  it('clearPlanReminder calls the api and reloads', async () => {
    mockApi.clearPlanReminder.mockResolvedValue(undefined);
    await useStore.getState().clearPlanReminder(3);
    expect(mockApi.clearPlanReminder).toHaveBeenCalledWith(3);
    expect(mockApi.getTrip).toHaveBeenCalledWith(7);
  });
});

const mk = (id: number, msg: string): FlightAlert => ({
  id,
  plan_part_id: 1,
  plan_id: 1,
  trip_id: 1,
  ident: 'BA286',
  kind: 'gate',
  status: 'Scheduled',
  message: msg,
  created_at: '2026-06-01T00:00:00Z',
});

describe('alertsSlice inbox', () => {
  beforeEach(() => {
    useStore.setState({
      alerts: [],
      notifications: { friend_requests_pending: 0, unread_alerts: 0 },
    });
  });

  it('loadAlerts fills the list (unread count is owned by notifications, not loadAlerts)', async () => {
    mockApi.getAlerts.mockResolvedValue([mk(1, 'a'), mk(2, 'b')]);
    await useStore.getState().loadAlerts();
    expect(useStore.getState().alerts).toHaveLength(2);
  });

  it('applyIncomingAlert prepends and increments notifications.unread_alerts (the badge counter)', () => {
    useStore.setState({
      alerts: [mk(1, 'a')],
      notifications: { friend_requests_pending: 0, unread_alerts: 1 },
    });
    useStore.getState().applyIncomingAlert(mk(2, 'b'));
    expect(useStore.getState().alerts[0].id).toBe(2);
    // notifications.unread_alerts is the value the avatar badge reads — it must
    // increment when a live alert arrives, so the badge updates without a reload.
    expect(useStore.getState().notifications.unread_alerts).toBe(2);
  });

  it('applyIncomingAlert maps the FlightAlert SSE payload into a NotificationItem', () => {
    useStore.setState({
      alerts: [],
      notifications: { friend_requests_pending: 0, unread_alerts: 0, unread_shares: 0 },
    });
    useStore.getState().applyIncomingAlert(mk(7, 'gate change'));
    const stored = useStore.getState().alerts[0];
    expect(stored).toEqual({
      id: 7,
      source: 'flight',
      kind: 'gate',
      trip_id: 1,
      plan_id: 1,
      plan_part_id: 1,
      message: 'gate change',
      created_at: '2026-06-01T00:00:00Z',
      read_at: undefined,
    });
    // plan_part_id is preserved for tracker deep-linking.
    expect(stored.plan_part_id).toBe(1);
    // Truly flight-only fields (ident, status) are still not carried over.
    expect('ident' in stored).toBe(false);
    expect('status' in stored).toBe(false);
  });

  it('applyIncomingAlert dedupes a redelivered alert by id (no double-count)', () => {
    useStore.setState({
      alerts: [mk(1, 'a')],
      notifications: { friend_requests_pending: 0, unread_alerts: 1 },
    });
    useStore.getState().applyIncomingAlert(mk(1, 'a')); // same id redelivered
    expect(useStore.getState().alerts).toHaveLength(1);
    expect(useStore.getState().notifications.unread_alerts).toBe(1);
  });

  it('applyIncomingAlert does not bump the badge for an already-read alert', () => {
    useStore.setState({
      alerts: [],
      notifications: { friend_requests_pending: 0, unread_alerts: 0 },
    });
    useStore.getState().applyIncomingAlert({ ...mk(5, 'seen'), read_at: '2026-06-01T01:00:00Z' });
    expect(useStore.getState().alerts).toHaveLength(1);
    expect(useStore.getState().notifications.unread_alerts).toBe(0);
  });

  it('markAlertsRead zeroes notifications.unread_alerts and stamps read_at locally', async () => {
    mockApi.markAlertsRead.mockResolvedValue(undefined);
    useStore.setState({
      alerts: [mk(1, 'a')],
      notifications: { friend_requests_pending: 0, unread_alerts: 1 },
    });
    await useStore.getState().markAlertsRead();
    expect(useStore.getState().notifications.unread_alerts).toBe(0);
    expect(useStore.getState().alerts[0].read_at).toBeTruthy();
  });

  it('markAlertsRead rolls back the optimistic update when the server call fails', async () => {
    mockApi.markAlertsRead.mockRejectedValue(new Error('boom'));
    useStore.setState({
      alerts: [mk(1, 'a')],
      notifications: { friend_requests_pending: 0, unread_alerts: 1 },
    });
    await useStore.getState().markAlertsRead();
    // State restored to pre-call values so the badge stays in sync with the server.
    expect(useStore.getState().notifications.unread_alerts).toBe(1);
    expect(useStore.getState().alerts[0].read_at).toBeUndefined();
    expect(useStore.getState().error).toBe('boom');
  });

  it('markAlertsRead zeroes BOTH unread_alerts and unread_shares optimistically', async () => {
    mockApi.markAlertsRead.mockResolvedValue(undefined);
    useStore.setState({
      alerts: [mk(1, 'a')],
      notifications: { friend_requests_pending: 0, unread_alerts: 1, unread_shares: 2 },
    });
    await useStore.getState().markAlertsRead();
    expect(useStore.getState().notifications.unread_alerts).toBe(0);
    expect(useStore.getState().notifications.unread_shares).toBe(0);
  });

  it('markAlertsRead rolls back unread_shares too on server failure', async () => {
    mockApi.markAlertsRead.mockRejectedValue(new Error('net'));
    useStore.setState({
      alerts: [mk(1, 'a')],
      notifications: { friend_requests_pending: 0, unread_alerts: 1, unread_shares: 3 },
    });
    await useStore.getState().markAlertsRead();
    expect(useStore.getState().notifications.unread_shares).toBe(3);
  });

  it('applyIncomingAlert does NOT dedupe a flight alert whose id collides with a share notification', () => {
    // Share notification (kind='share') already in the inbox with id=5.
    useStore.setState({
      alerts: [
        {
          id: 5,
          source: 'notification',
          kind: 'share',
          trip_id: 1,
          plan_id: 1,
          message: 'Alice shared Rome',
          created_at: '2026-06-01T00:00:00Z',
        },
      ],
      notifications: { friend_requests_pending: 0, unread_alerts: 0, unread_shares: 1 },
    });
    // Incoming flight alert with the same id=5 but a different kind.
    useStore.getState().applyIncomingAlert(mk(5, 'gate change'));
    // Both items must coexist — the flight alert must NOT be suppressed.
    const alerts = useStore.getState().alerts;
    expect(alerts).toHaveLength(2);
    expect(alerts.some((a) => a.kind === 'gate' && a.id === 5)).toBe(true);
    expect(alerts.some((a) => a.kind === 'share' && a.id === 5)).toBe(true);
  });

  it('applyIncomingAlert still dedupes a redelivered flight alert (same kind AND id)', () => {
    useStore.setState({
      alerts: [mk(3, 'original')],
      notifications: { friend_requests_pending: 0, unread_alerts: 1 },
    });
    useStore.getState().applyIncomingAlert(mk(3, 'original')); // exact same kind+id
    expect(useStore.getState().alerts).toHaveLength(1);
    expect(useStore.getState().notifications.unread_alerts).toBe(1);
  });

  const item = (over: Partial<NotificationItem> = {}): NotificationItem => ({
    id: 1,
    source: 'flight',
    kind: 'gate',
    trip_id: 1,
    plan_id: 1,
    plan_part_id: 1,
    message: 'm',
    created_at: '2026-06-01T00:00:00Z',
    ...over,
  });

  it('deleteAlert removes the item and decrements the matching unread counter', async () => {
    mockApi.deleteAlert.mockResolvedValue(undefined);
    const unread = item({ id: 9, read_at: undefined });
    useStore.setState({
      alerts: [unread],
      notifications: { friend_requests_pending: 0, unread_alerts: 1, unread_shares: 0 },
    });
    await useStore.getState().deleteAlert(unread);
    expect(mockApi.deleteAlert).toHaveBeenCalledWith('flight', 9);
    expect(useStore.getState().alerts).toHaveLength(0);
    expect(useStore.getState().notifications.unread_alerts).toBe(0);
  });

  it('deleteAlert decrements unread_shares for a notification-source item', async () => {
    mockApi.deleteAlert.mockResolvedValue(undefined);
    const share = item({ id: 4, source: 'notification', kind: 'share', plan_part_id: undefined });
    useStore.setState({
      alerts: [share],
      notifications: { friend_requests_pending: 0, unread_alerts: 0, unread_shares: 2 },
    });
    await useStore.getState().deleteAlert(share);
    expect(mockApi.deleteAlert).toHaveBeenCalledWith('notification', 4);
    expect(useStore.getState().notifications.unread_shares).toBe(1);
  });

  it('deleteAlert leaves the unread counter untouched for an already-read item', async () => {
    mockApi.deleteAlert.mockResolvedValue(undefined);
    const read = item({ id: 2, read_at: '2026-06-01T01:00:00Z' });
    useStore.setState({
      alerts: [read],
      notifications: { friend_requests_pending: 0, unread_alerts: 3, unread_shares: 0 },
    });
    await useStore.getState().deleteAlert(read);
    expect(useStore.getState().notifications.unread_alerts).toBe(3);
  });

  it('deleteAlert keys on (source, id) so a colliding id in the other source survives', async () => {
    mockApi.deleteAlert.mockResolvedValue(undefined);
    const flight = item({ id: 5, source: 'flight' });
    const share = item({ id: 5, source: 'notification', kind: 'share', plan_part_id: undefined });
    useStore.setState({
      alerts: [flight, share],
      notifications: { friend_requests_pending: 0, unread_alerts: 1, unread_shares: 1 },
    });
    await useStore.getState().deleteAlert(flight);
    const alerts = useStore.getState().alerts;
    expect(alerts).toHaveLength(1);
    expect(alerts[0].source).toBe('notification');
  });

  it('deleteAlert rolls back the optimistic removal when the server call fails', async () => {
    mockApi.deleteAlert.mockRejectedValue(new Error('boom'));
    const unread = item({ id: 9 });
    useStore.setState({
      alerts: [unread],
      notifications: { friend_requests_pending: 0, unread_alerts: 1, unread_shares: 0 },
    });
    await useStore.getState().deleteAlert(unread);
    expect(useStore.getState().alerts).toHaveLength(1);
    expect(useStore.getState().notifications.unread_alerts).toBe(1);
    expect(useStore.getState().error).toBe('boom');
  });

  it('clearAlerts empties the list and zeroes both unread counters', async () => {
    mockApi.clearAlerts.mockResolvedValue(undefined);
    useStore.setState({
      alerts: [item({ id: 1 }), item({ id: 2 })],
      notifications: { friend_requests_pending: 0, unread_alerts: 2, unread_shares: 1 },
    });
    await useStore.getState().clearAlerts();
    expect(mockApi.clearAlerts).toHaveBeenCalled();
    expect(useStore.getState().alerts).toHaveLength(0);
    expect(useStore.getState().notifications.unread_alerts).toBe(0);
    expect(useStore.getState().notifications.unread_shares).toBe(0);
  });

  it('clearAlerts rolls back when the server call fails', async () => {
    mockApi.clearAlerts.mockRejectedValue(new Error('net'));
    useStore.setState({
      alerts: [item({ id: 1 })],
      notifications: { friend_requests_pending: 0, unread_alerts: 1, unread_shares: 0 },
    });
    await useStore.getState().clearAlerts();
    expect(useStore.getState().alerts).toHaveLength(1);
    expect(useStore.getState().notifications.unread_alerts).toBe(1);
    expect(useStore.getState().error).toBe('net');
  });
});
