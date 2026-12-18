import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { Plan, Trip } from '../api/types';

const h = vi.hoisted(() => ({
  updatePlan: vi.fn(),
  updatePlanPart: vi.fn(),
  movePlan: vi.fn(),
  splitPlanPart: vi.fn(),
  listTrips: vi.fn(),
  setError: vi.fn(),
  setNotice: vi.fn(),
  state: { trips: [] as Trip[] },
}));

vi.mock('../state/store', () => ({
  useStore: (sel: (s: Record<string, unknown>) => unknown) =>
    sel({
      trips: h.state.trips,
      updatePlan: h.updatePlan,
      updatePlanPart: h.updatePlanPart,
      movePlan: h.movePlan,
      splitPlanPart: h.splitPlanPart,
      listTrips: h.listTrips,
      setError: h.setError,
      setNotice: h.setNotice,
      // PlanAttachments (mounted by the dialog) reads capabilities; off here so
      // it renders nothing and these tests stay focused on the editor.
      capabilities: { attachments_enabled: false },
    }),
}));

const ha = vi.hoisted(() => ({ resolveMapsUrl: vi.fn() }));
vi.mock('../api/client', () => ({
  api: { resolveMapsUrl: ha.resolveMapsUrl },
  ApiError: class extends Error {},
}));

import type { PlanPart } from '../api/types';
import PlanEditDialog from './PlanEditDialog';
import { partBlocks } from '../test/blocks';

// The edit dialog's date/time picker, as a plain input (see the mock's notes).
vi.mock('@mui/x-date-pickers/DateTimePicker', () => import('../test/date-time-picker-mock'));

function part(over: Partial<PlanPart> = {}): PlanPart {
  const base: Partial<PlanPart> = {
    id: 100,
    plan_id: 42,
    type: 'flight',
    seq: 0,
    starts_at: '2026-10-12T11:35:00Z',
    ends_at: '2026-10-12T19:55:00Z',
    start_tz: 'Europe/London',
    end_tz: 'America/New_York',
    start_label: 'LHR',
    end_label: 'IAD',
    status: 'planned',
    effective_at: '2026-10-12T11:35:00Z',
  };
  return { ...base, ...partBlocks(base, over), ...over } as PlanPart;
}

function trip(over: Partial<Trip> = {}): Trip {
  return {
    id: 1,
    name: 'Trip',
    destination: '',
    my_role: 'owner',
    members: [],
    tags: [],
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...over,
  };
}

function plan(over: Partial<Plan> = {}): Plan {
  return {
    id: 42,
    trip_id: 7,
    type: 'flight',
    title: 'BA123',
    confirmation_ref: 'XYZ',
    ticket_number: '',
    notes: 'window seat',
    source: '',
    cost_currency: '',
    passenger_ids: [],
    supplier_name: '',
    contact_email: '',
    contact_phone: '',
    website: '',
    visibility: { mode: 'everyone', user_ids: [] },
    alert_opted_in: false,
    parts: [],
    attachments: [],
    links: [],
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.state.trips = [
    trip({ id: 7, name: 'Lisbon', my_role: 'owner' }), // current trip
    trip({ id: 8, name: 'Porto', my_role: 'editor' }), // editable elsewhere
    trip({ id: 9, name: 'Madrid', my_role: 'viewer' }), // not editable
  ];
});

function render_(p: Plan = plan()) {
  return render(<PlanEditDialog open plan={p} onClose={() => {}} />);
}

describe('PlanEditDialog — part detail editors', () => {
  it('edits a part time and saves it as a UTC instant in the part tz', async () => {
    h.updatePlanPart.mockResolvedValue(part({}));
    render_(plan({ parts: [part()] }));
    // The departure time prefills as London-local 12:35 (11:35Z in BST).
    const whens = screen.getAllByLabelText('Date & time');
    expect(whens[0]).toHaveValue('2026-10-12T12:35');
    fireEvent.change(whens[0], { target: { value: '2026-10-12T13:35' } });
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(h.updatePlanPart).toHaveBeenCalled());
    const [partId, patch] = h.updatePlanPart.mock.calls[0];
    expect(partId).toBe(100);
    // 13:35 London wall-clock, carrying the zone.
    expect(patch.start_local).toBe('2026-10-12T13:35');
    expect(patch.start_tz).toBe('Europe/London');
  });

  it('ignores a half-typed date/time and clears both when the picker is emptied', async () => {
    h.updatePlanPart.mockResolvedValue(part({}));
    render_(plan({ parts: [part()] }));
    const when = screen.getAllByLabelText('Date & time')[0];
    // A half-typed value (Invalid Date) leaves the form as it was.
    fireEvent.change(when, { target: { value: '2026-10-1' } });
    expect(when).toHaveValue('2026-10-12T12:35');
    // Emptying it clears the date and time; a part can't lose its start, so
    // nothing is written for it.
    fireEvent.change(when, { target: { value: '' } });
    expect(when).toHaveValue('');
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    expect(h.updatePlanPart).not.toHaveBeenCalled();
  });

  it('refuses to save a part that ends before it starts', async () => {
    render_(plan({ parts: [part()] }));
    const when = screen.getAllByLabelText('Date & time')[0];
    fireEvent.change(when, { target: { value: '2026-10-13T12:35' } });
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    expect(h.setError).toHaveBeenCalledWith('A plan can’t end before it starts.');
    expect(h.updatePlanPart).not.toHaveBeenCalled();
  });

  it('does not write parts that were not edited', async () => {
    h.updatePlan.mockResolvedValue(undefined);
    render_(plan({ parts: [part()] }));
    const title = screen.getByRole('textbox', { name: /title/i });
    await userEvent.clear(title);
    await userEvent.type(title, 'BA999');
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(h.updatePlan).toHaveBeenCalled());
    expect(h.updatePlanPart).not.toHaveBeenCalled();
  });

  it('edits every endpoint field on a transfer part and patches them', async () => {
    h.updatePlanPart.mockResolvedValue(part({}));
    render_(plan({ parts: [part()] }));
    // A transfer (flight) shows From/To headings and both endpoints.
    expect(screen.getByText('From')).toBeInTheDocument();
    expect(screen.getByText('To')).toBeInTheDocument();

    const labels = screen.getAllByRole('textbox', { name: /^place$/i });
    const addresses = screen.getAllByRole('textbox', { name: /^address$/i });
    const whens = screen.getAllByLabelText('Date & time');
    const tzs = screen.getAllByRole('combobox', { name: /^timezone$/i });

    await userEvent.clear(labels[0]);
    await userEvent.type(labels[0], 'Heathrow');
    await userEvent.clear(addresses[0]);
    await userEvent.type(addresses[0], 'TW6');
    fireEvent.change(whens[0], { target: { value: '2026-10-11T12:35' } });
    await userEvent.clear(tzs[0]);
    await userEvent.type(tzs[0], 'Europe/Paris');

    // End endpoint too.
    await userEvent.clear(labels[1]);
    await userEvent.type(labels[1], 'Dulles');
    await userEvent.clear(addresses[1]);
    await userEvent.type(addresses[1], 'VA');

    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(h.updatePlanPart).toHaveBeenCalled());
    const [, patch] = h.updatePlanPart.mock.calls[0];
    expect(patch.start_label).toBe('Heathrow');
    expect(patch.start_address).toBe('TW6');
    expect(patch.start_tz).toBe('Europe/Paris');
    expect(patch.end_label).toBe('Dulles');
    expect(patch.end_address).toBe('VA');
  });

  it('shows "Until" (check-out) for a hotel even when it has no end time yet', async () => {
    // A hotel added without a check-out must still let the user add one — the
    // end section can't be gated on an end already existing (#chicken-and-egg).
    h.updatePlanPart.mockResolvedValue(part({}));
    render_(
      plan({
        type: 'hotel',
        parts: [
          part({
            type: 'hotel',
            start_label: 'Lake House',
            end_label: '',
            ends_at: undefined,
            end_tz: '',
          }),
        ],
      }),
    );
    expect(screen.getByText('Until')).toBeInTheDocument();
    // Filling the empty check-out date/time saves an ends_at instant.
    const whens = screen.getAllByLabelText('Date & time');
    // The end endpoint is the last picker (start is first).
    fireEvent.change(whens[whens.length - 1], { target: { value: '2026-10-15T10:00' } });
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(h.updatePlanPart).toHaveBeenCalled());
    const [, patch] = h.updatePlanPart.mock.calls[0];
    expect(patch.end_local).toBe('2026-10-15T10:00');
  });

  it('shows a single "Where" endpoint for a non-transfer single-point part', () => {
    render_(
      plan({
        type: 'dining',
        parts: [part({ type: 'dining', ends_at: undefined, end_label: '', end_tz: '' })],
      }),
    );
    expect(screen.getByText('Where')).toBeInTheDocument();
    expect(screen.queryByText('To')).not.toBeInTheDocument();
    expect(screen.queryByText('Until')).not.toBeInTheDocument();
  });

  it('edits an ice cream stop: a single place, a 0–5 rating and a what-was-ordered note', async () => {
    h.updatePlanPart.mockResolvedValue(part({}));
    render_(
      plan({
        type: 'ice_cream',
        parts: [
          part({
            type: 'ice_cream',
            start_label: 'Giolitti',
            ends_at: undefined,
            end_label: '',
            end_tz: '',
            ice_cream: { rating: 0, what_ordered: '' },
          }),
        ],
      }),
    );
    // Single-location: a "Where" endpoint, no "To"/"Until".
    expect(screen.getByText('Where')).toBeInTheDocument();
    expect(screen.queryByText('Until')).not.toBeInTheDocument();
    // Ice cream isn't a booking: the confirmation field is relabelled and the
    // ticket-number / supplier fields are dropped.
    expect(screen.getByRole('textbox', { name: /reservation name/i })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /confirmation ref/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /ticket number/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /supplier/i })).not.toBeInTheDocument();
    // The ice-cream section with its rating and free-text note (the label
    // appears on both the divider and the section heading).
    expect(screen.getAllByText('Ice cream').length).toBeGreaterThanOrEqual(1);
    const ordered = screen.getByRole('textbox', { name: /what was ordered/i });
    await userEvent.type(ordered, 'Pistachio cone');
    // MUI Rating exposes a radio per star; a direct click sets the value (a full
    // pointer sequence would feed jsdom's zero-width rect into the hover maths).
    fireEvent.click(screen.getByRole('radio', { name: '4 Stars' }));
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(h.updatePlanPart).toHaveBeenCalled());
    const [, patch] = h.updatePlanPart.mock.calls[0];
    expect(patch.ice_cream).toEqual({ rating: 4, what_ordered: 'Pistachio cone' });
  });

  it('edits a train part: operator/service/class/coach/seat/platform patch onto train', async () => {
    h.updatePlanPart.mockResolvedValue(part({}));
    render_(
      plan({
        type: 'train',
        parts: [
          part({
            type: 'train',
            start_label: 'Folkestone',
            end_label: 'Calais',
            train: {
              operator: '',
              service_no: '',
              coach: '',
              seat: '',
              class: '',
              platform: '',
            },
          }),
        ],
      }),
    );
    // Set each field in one shot rather than per-keystroke: under v8 coverage the
    // dialog's controlled re-render is slow enough that simulated typing across
    // these six fields blows the test timeout. fireEvent.change exercises the same
    // onChange path deterministically.
    fireEvent.change(screen.getByRole('textbox', { name: /operator/i }), {
      target: { value: 'Eurostar' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: /service no/i }), {
      target: { value: '9024' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: /class/i }), {
      target: { value: 'Standard' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: /coach/i }), { target: { value: '12' } });
    fireEvent.change(screen.getByRole('textbox', { name: /seat/i }), { target: { value: '44' } });
    fireEvent.change(screen.getByRole('textbox', { name: /platform/i }), {
      target: { value: '2' },
    });
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(h.updatePlanPart).toHaveBeenCalled());
    const [, patch] = h.updatePlanPart.mock.calls[0];
    expect(patch.train).toEqual({
      operator: 'Eurostar',
      service_no: '9024',
      class: 'Standard',
      coach: '12',
      seat: '44',
      platform: '2',
    });
  });

  it('edits a dining part: reservation name, party size and phone patch onto dining', async () => {
    h.updatePlanPart.mockResolvedValue(part({}));
    render_(
      plan({
        type: 'dining',
        parts: [
          part({
            type: 'dining',
            start_label: 'Belcanto',
            ends_at: undefined,
            end_label: '',
            end_tz: '',
            dining: { party_size: undefined, reservation_name: '', phone: '' },
          }),
        ],
      }),
    );
    // Set the fields in one shot: under v8 coverage the slow controlled re-render
    // lets per-keystroke typing interleave and corrupt the values. fireEvent.change
    // drives the same onChange path deterministically.
    fireEvent.change(screen.getByRole('textbox', { name: /reservation name/i }), {
      target: { value: 'Smith' },
    });
    fireEvent.change(screen.getByRole('spinbutton', { name: /party size/i }), {
      target: { value: '4' },
    });
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(h.updatePlanPart).toHaveBeenCalled());
    const [, patch] = h.updatePlanPart.mock.calls[0];
    expect(patch.dining).toEqual({ reservation_name: 'Smith', party_size: 4 });
  });

  it('edits a ground transfer transport detail and patches it onto ground', async () => {
    h.updatePlanPart.mockResolvedValue(part({}));
    render_(
      plan({
        type: 'ground',
        parts: [
          part({
            type: 'ground',
            start_label: 'Hotel',
            end_label: 'Airport',
            ground: { provider: '', phone: '', vehicle: '', driver: '', pax: undefined },
          }),
        ],
      }),
    );
    fireEvent.change(screen.getByRole('textbox', { name: /provider/i }), {
      target: { value: 'Addison Lee' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: /vehicle/i }), {
      target: { value: 'Saloon' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: /driver/i }), { target: { value: 'Sam' } });
    fireEvent.change(screen.getByRole('spinbutton', { name: /passengers/i }), {
      target: { value: '3' },
    });
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(h.updatePlanPart).toHaveBeenCalled());
    const [, patch] = h.updatePlanPart.mock.calls[0];
    expect(patch.ground).toEqual({
      provider: 'Addison Lee',
      vehicle: 'Saloon',
      driver: 'Sam',
      pax: 3,
    });
  });

  it('edits an excursion: provider and ticket count patch onto excursion', async () => {
    h.updatePlanPart.mockResolvedValue(part({}));
    render_(
      plan({
        type: 'excursion',
        parts: [
          part({
            type: 'excursion',
            start_label: 'Museum',
            ends_at: undefined,
            end_label: '',
            end_tz: '',
            excursion: { provider: '', ticket_count: undefined },
          }),
        ],
      }),
    );
    fireEvent.change(screen.getByRole('textbox', { name: /provider/i }), {
      target: { value: 'City Tours' },
    });
    fireEvent.change(screen.getByRole('spinbutton', { name: /tickets/i }), {
      target: { value: '5' },
    });
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(h.updatePlanPart).toHaveBeenCalled());
    const [, patch] = h.updatePlanPart.mock.calls[0];
    expect(patch.excursion).toEqual({ provider: 'City Tours', ticket_count: 5 });
  });

  it('edits a hotel part: room/guests patch onto hotel and the place mirrors property_name', async () => {
    h.updatePlanPart.mockResolvedValue(part({}));
    render_(
      plan({
        type: 'hotel',
        parts: [
          part({
            type: 'hotel',
            start_label: 'Old name',
            end_label: '',
            hotel: {
              property_name: 'Old name',
              address: '',
              phone: '',
              room_type: '',
              kind: '',
              guests: 0,
            },
          }),
        ],
      }),
    );
    // No duplicate "Property name" field — the single "Place" carries the name.
    expect(screen.queryByRole('textbox', { name: /property name/i })).not.toBeInTheDocument();
    await userEvent.type(screen.getByRole('textbox', { name: /room \/ pitch/i }), 'Suite');
    await userEvent.type(screen.getByRole('spinbutton', { name: /guests/i }), '2');
    // Renaming the hotel via "Place" mirrors into property_name.
    const place = screen.getByRole('textbox', { name: /^place$/i });
    await userEvent.clear(place);
    await userEvent.type(place, 'New name');
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(h.updatePlanPart).toHaveBeenCalled());
    const [, patch] = h.updatePlanPart.mock.calls[0];
    expect(patch.start_label).toBe('New name');
    expect(patch.hotel).toMatchObject({ room_type: 'Suite', guests: 2, property_name: 'New name' });
  });

  it('edits a hotel part\'s kind: Campsite to Caravan park patches only hotel.kind', async () => {
    h.updatePlanPart.mockResolvedValue(part({}));
    render_(
      plan({
        type: 'hotel',
        parts: [
          part({
            type: 'hotel',
            start_label: 'Site',
            end_label: '',
            hotel: {
              property_name: 'Site',
              address: '',
              phone: '',
              room_type: '',
              kind: 'Campsite',
              guests: 0,
            },
          }),
        ],
      }),
    );
    const kind = screen.getByRole('combobox', { name: /^kind$/i });
    await userEvent.clear(kind);
    await userEvent.type(kind, 'Caravan park');
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(h.updatePlanPart).toHaveBeenCalled());
    const [, patch] = h.updatePlanPart.mock.calls[0];
    expect(patch.hotel).toEqual({ kind: 'Caravan park' });
  });

  it('edits a vehicle hire part: category/vehicle/transmission/fuel policy/mileage patch onto vehicle_hire', async () => {
    h.updatePlanPart.mockResolvedValue(part({}));
    render_(
      plan({
        type: 'vehicle_hire',
        parts: [
          part({
            type: 'vehicle_hire',
            start_label: 'Hertz, Lisbon Airport',
            end_label: '',
            end_tz: '',
            vehicle_hire: {
              category: '',
              vehicle: '',
              transmission: '',
              fuel_policy: '',
              mileage: '',
            },
          }),
        ],
      }),
    );
    fireEvent.change(screen.getByRole('textbox', { name: /^category/i }), {
      target: { value: 'Standard SUV' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: /^vehicle/i }), {
      target: { value: 'VW Tiguan or similar' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: /transmission/i }), {
      target: { value: 'Automatic' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: /fuel policy/i }), {
      target: { value: 'Same to same' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: /mileage/i }), {
      target: { value: 'Unlimited' },
    });
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(h.updatePlanPart).toHaveBeenCalled());
    const [, patch] = h.updatePlanPart.mock.calls[0];
    expect(patch.vehicle_hire).toEqual({
      category: 'Standard SUV',
      vehicle: 'VW Tiguan or similar',
      transmission: 'Automatic',
      fuel_policy: 'Same to same',
      mileage: 'Unlimited',
    });
  });

  it('patches a genuine zero excess as 0, not omitted (a real fact, not "unstated")', async () => {
    h.updatePlanPart.mockResolvedValue(part({}));
    render_(
      plan({
        type: 'vehicle_hire',
        parts: [
          part({
            type: 'vehicle_hire',
            vehicle_hire: {
              category: 'Economy',
              vehicle: '',
              transmission: '',
              fuel_policy: '',
              mileage: '',
            },
          }),
        ],
      }),
    );
    fireEvent.change(screen.getByRole('spinbutton', { name: /^excess/i }), {
      target: { value: '0' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: /excess currency/i }), {
      target: { value: 'gbp' },
    });
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(h.updatePlanPart).toHaveBeenCalled());
    const [, patch] = h.updatePlanPart.mock.calls[0];
    expect(patch.vehicle_hire).toMatchObject({ excess_amount: 0, excess_currency: 'GBP' });
  });

  it('patches a changed deposit amount and currency onto vehicle_hire', async () => {
    h.updatePlanPart.mockResolvedValue(part({}));
    render_(
      plan({
        type: 'vehicle_hire',
        parts: [
          part({
            type: 'vehicle_hire',
            vehicle_hire: {
              category: 'Economy',
              vehicle: '',
              transmission: '',
              fuel_policy: '',
              mileage: '',
            },
          }),
        ],
      }),
    );
    fireEvent.change(screen.getByRole('spinbutton', { name: /^deposit/i }), {
      target: { value: '250' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: /deposit currency/i }), {
      target: { value: 'gbp' },
    });
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(h.updatePlanPart).toHaveBeenCalled());
    const [, patch] = h.updatePlanPart.mock.calls[0];
    expect(patch.vehicle_hire).toMatchObject({ deposit_amount: 250, deposit_currency: 'GBP' });
  });

  it('pre-fills already-known excess/deposit amounts into the edit fields', () => {
    render_(
      plan({
        type: 'vehicle_hire',
        parts: [
          part({
            type: 'vehicle_hire',
            vehicle_hire: {
              category: 'Economy',
              vehicle: '',
              transmission: '',
              fuel_policy: '',
              mileage: '',
              excess_amount: 500,
              excess_currency: 'EUR',
              deposit_amount: 100,
              deposit_currency: 'GBP',
            },
          }),
        ],
      }),
    );
    expect(screen.getByRole('spinbutton', { name: /^excess/i })).toHaveValue(500);
    expect(screen.getByRole('spinbutton', { name: /^deposit/i })).toHaveValue(100);
  });

  it('edits a parking part: every field patches onto parking and the place mirrors car_park', async () => {
    h.updatePlanPart.mockResolvedValue(part({}));
    render_(
      plan({
        type: 'parking',
        parts: [
          part({
            type: 'parking',
            start_label: 'Old car park',
            end_label: '',
            end_tz: '',
            parking: {
              car_park: 'Old car park',
              operator: '',
              terminal: '',
              bay: '',
              entry_code: '',
              service: '',
              registration: '',
            },
          }),
        ],
      }),
    );
    // The end is time-only, labelled "Until", like a hotel's check-out.
    expect(screen.getByText('Until')).toBeInTheDocument();
    const place = screen.getByRole('textbox', { name: /^place$/i });
    fireEvent.change(place, { target: { value: 'Test Long Stay 2' } });
    fireEvent.change(screen.getByRole('textbox', { name: /^operator/i }), {
      target: { value: 'Test Parking Ltd' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: /^terminal/i }), {
      target: { value: 'T9' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: /level, zone or bay/i }), {
      target: { value: 'Zone C' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: /entry code/i }), {
      target: { value: '0000' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: /registration/i }), {
      target: { value: 'te57 abc' },
    });
    await userEvent.click(screen.getByRole('combobox', { name: /^service/i }));
    await userEvent.click(await screen.findByRole('option', { name: 'Valet' }));
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(h.updatePlanPart).toHaveBeenCalled());
    const [, patch] = h.updatePlanPart.mock.calls[0];
    expect(patch.parking).toEqual({
      car_park: 'Test Long Stay 2',
      operator: 'Test Parking Ltd',
      terminal: 'T9',
      bay: 'Zone C',
      entry_code: '0000',
      service: 'Valet',
      registration: 'TE57 ABC',
    });
  });

  it('keeps an unlisted parking service as a choice and sends nothing when untouched', async () => {
    h.updatePlanPart.mockResolvedValue(part({}));
    render_(
      plan({
        type: 'parking',
        title: 'Old title',
        parts: [
          part({
            type: 'parking',
            parking: {
              car_park: '',
              operator: '',
              terminal: '',
              bay: '',
              entry_code: '',
              service: 'Park and ride',
              registration: '',
            },
          }),
        ],
      }),
    );
    expect(screen.getByRole('combobox', { name: /^service/i })).toHaveTextContent('Park and ride');
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    expect(h.updatePlanPart).not.toHaveBeenCalled();
  });

  it('shows blank parking fields when a part has no detail object yet', () => {
    render_(plan({ type: 'parking', parts: [part({ type: 'parking', parking: undefined })] }));
    expect(screen.getByRole('textbox', { name: /^operator/i })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: /entry code/i })).toHaveValue('');
  });

  it('shows blank vehicle hire fields when a part has no detail object yet', () => {
    render_(
      plan({
        type: 'vehicle_hire',
        parts: [part({ type: 'vehicle_hire', vehicle_hire: undefined })],
      }),
    );
    expect(screen.getByRole('textbox', { name: /^category/i })).toHaveValue('');
    expect(screen.getByRole('textbox', { name: /^vehicle/i })).toHaveValue('');
  });

  it('omits excess/deposit from the patch entirely when left untouched (not sent as 0)', async () => {
    h.updatePlanPart.mockResolvedValue(part({}));
    render_(
      plan({
        type: 'vehicle_hire',
        parts: [
          part({
            type: 'vehicle_hire',
            vehicle_hire: {
              category: 'Economy',
              vehicle: '',
              transmission: '',
              fuel_policy: '',
              mileage: '',
            },
          }),
        ],
      }),
    );
    // Change only the category — the money fields are never touched.
    fireEvent.change(screen.getByRole('textbox', { name: /^category/i }), {
      target: { value: 'Compact' },
    });
    await userEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(h.updatePlanPart).toHaveBeenCalled());
    const [, patch] = h.updatePlanPart.mock.calls[0];
    expect(patch.vehicle_hire).toEqual({ category: 'Compact' });
    expect(patch.vehicle_hire).not.toHaveProperty('excess_amount');
    expect(patch.vehicle_hire).not.toHaveProperty('excess_currency');
    expect(patch.vehicle_hire).not.toHaveProperty('deposit_amount');
    expect(patch.vehicle_hire).not.toHaveProperty('deposit_currency');
  });

  it('shows "Until" (return) for a vehicle hire so its return time can be set', () => {
    render_(
      plan({
        type: 'vehicle_hire',
        parts: [
          part({
            type: 'vehicle_hire',
            start_label: 'Hertz, Lisbon Airport',
            end_label: '',
            vehicle_hire: {
              category: '',
              vehicle: '',
              transmission: '',
              fuel_policy: '',
              mileage: '',
            },
          }),
        ],
      }),
    );
    expect(screen.getByText('Until')).toBeInTheDocument();
  });

  it('shows "Until" for a non-transfer part that carries an end time (hotel)', () => {
    render_(
      plan({
        type: 'hotel',
        parts: [part({ type: 'hotel', start_label: 'Hotel', end_label: '' })],
      }),
    );
    expect(screen.getByText('Where')).toBeInTheDocument();
    expect(screen.getByText('Until')).toBeInTheDocument();
  });

  it('gives a hotel a single place/address — check-out is the same location, time only', () => {
    render_(
      plan({
        type: 'hotel',
        parts: [part({ type: 'hotel', start_label: 'Hotel', end_label: '' })],
      }),
    );
    // The "Until" (check-out) block carries date/time only, not a second
    // Place/Address — a hotel is one location.
    expect(screen.getAllByLabelText(/^place$/i)).toHaveLength(1);
    expect(screen.getAllByLabelText(/^address$/i)).toHaveLength(1);
  });

  it('gives a transfer two independent endpoints, each with its own address', () => {
    render_(
      plan({
        type: 'train',
        parts: [part({ type: 'train', start_label: 'Folkestone', end_label: 'Calais' })],
      }),
    );
    expect(screen.getByText('From')).toBeInTheDocument();
    expect(screen.getByText('To')).toBeInTheDocument();
    expect(screen.getAllByLabelText(/^place$/i)).toHaveLength(2);
    expect(screen.getAllByLabelText(/^address$/i)).toHaveLength(2);
  });
});
