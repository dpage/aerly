import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { Capabilities, ProposedPlan, Trip } from '../api/types';

// Drive the DateTimePicker through a plain controlled input so the manual
// form's dates are deterministic.
vi.mock('@mui/x-date-pickers/DateTimePicker', () => ({
  DateTimePicker: ({
    label,
    value,
    onChange,
  }: {
    label: string;
    value: Date | null;
    onChange: (d: Date | null) => void;
  }) => (
    <input
      aria-label={label}
      type="datetime-local"
      value={value ? new Date(value).toISOString().slice(0, 16) : ''}
      onChange={(e) => onChange(e.target.value ? new Date(e.target.value) : null)}
    />
  ),
}));

const h = vi.hoisted(() => ({
  state: {
    trips: [] as Trip[],
    listTrips: vi.fn(),
    currentTrip: null as (Trip & { plans: [] }) | null,
    capabilities: { resolver_available: false } as Capabilities,
    ingestProposals: [] as ProposedPlan[],
    ingestBusy: false,
    createPlan: vi.fn(),
    ingest: vi.fn(),
    confirmIngest: vi.fn(),
    clearIngest: vi.fn(),
    setError: vi.fn(),
  },
}));

vi.mock('../state/store', () => ({
  useStore: (sel: (s: typeof h.state) => unknown) => sel(h.state),
}));

import { block } from '../test/blocks';
import AddToTripDialog from './AddToTripDialog';

beforeEach(() => {
  vi.clearAllMocks();
  h.state.trips = [];
  h.state.currentTrip = null;
  h.state.capabilities = { resolver_available: false } as Capabilities;
  h.state.ingestProposals = [];
  h.state.ingestBusy = false;
});

describe('AddToTripDialog - shell', () => {
  it('renders the four capture tabs', () => {
    render(<AddToTripDialog open tripId={1} onClose={vi.fn()} />);
    expect(screen.getByRole('tab', { name: 'Manual' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Paste text' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Upload' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'From email' })).toBeInTheDocument();
  });

  it('cancel calls onClose and clears pending proposals', async () => {
    const onClose = vi.fn();
    render(<AddToTripDialog open tripId={1} onClose={onClose} />);
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
    expect(h.state.clearIngest).toHaveBeenCalled();
  });

  it('shows the title "New plan" (always trip-scoped, no picker)', () => {
    render(<AddToTripDialog open tripId={1} onClose={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'New plan' })).toBeInTheDocument();
    // No trip picker — the trip is always known from the page it opened from.
    expect(screen.queryByLabelText('Trip')).not.toBeInTheDocument();
  });
});

describe('AddToTripDialog - manual tab', () => {
  it('builds a CreatePlanInput and calls createPlan', async () => {
    h.state.createPlan.mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(<AddToTripDialog open tripId={1} onClose={onClose} />);

    await userEvent.type(screen.getByLabelText(/Title/), 'Flight to Lisbon');
    await userEvent.type(screen.getByLabelText(/Flight number/), 'ba286');
    await userEvent.click(screen.getByRole('button', { name: 'Add plan' }));

    expect(h.state.createPlan).toHaveBeenCalledTimes(1);
    const [tripId, input] = h.state.createPlan.mock.calls[0];
    expect(tripId).toBe(1);
    expect(input.type).toBe('flight');
    expect(input.title).toBe('Flight to Lisbon');
    expect(input.parts).toHaveLength(1);
    expect(input.parts[0].flight.ident).toBe('BA286');
    expect(onClose).toHaveBeenCalled();
  });

  it('sends a flight as wall-clock digits with no zone and its ident', async () => {
    h.state.createPlan.mockResolvedValue(undefined);
    render(<AddToTripDialog open tripId={1} onClose={vi.fn()} />);
    await userEvent.type(screen.getByLabelText(/Title/), 'XX100');
    fireEvent.change(screen.getByLabelText('Departs'), { target: { value: '2026-07-01T15:00' } });
    fireEvent.change(screen.getByLabelText('Arrives'), { target: { value: '2026-07-01T18:30' } });
    expect(screen.queryByRole('combobox', { name: 'Time zone' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Add plan' }));

    const part = h.state.createPlan.mock.calls[0][1].parts[0];
    expect(part.starts_at).toBeUndefined();
    expect(part.start_local).toBe('2026-07-01T15:00');
    expect(part.start_tz).toBe('');
    expect(part.start_tz_source).toBe('floating');
    expect(part.end_local).toBe('2026-07-01T18:30');
    expect(part.end_tz).toBe('');
    expect(part.end_tz_source).toBe('floating');
  });

  it('pre-fills the zone from a neighbouring part as a guess', async () => {
    h.state.createPlan.mockResolvedValue(undefined);
    h.state.currentTrip = {
      id: 1,
      name: 'Test Trip',
      my_role: 'owner',
      members: [],
      tags: [],
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      plans: [
        {
          parts: [
            {
              id: 9,
              starts_at: '2026-06-30T09:00:00Z',
              start: block('2026-06-30T09:00:00Z', 'Asia/Tashkent'),
            },
          ],
        },
      ],
    } as never;
    render(<AddToTripDialog open tripId={1} onClose={vi.fn()} />);
    await userEvent.click(screen.getByLabelText('Type'));
    await userEvent.click(await screen.findByRole('option', { name: /dining/i }));
    await userEvent.type(screen.getByLabelText(/^Title/), 'Test Bistro');
    fireEvent.change(screen.getByLabelText('Time'), { target: { value: '2026-07-01T19:00' } });
    expect(screen.getByRole('combobox', { name: 'Time zone' })).toHaveValue('Asia/Tashkent');
    await userEvent.click(screen.getByRole('button', { name: 'Add plan' }));
    const part = h.state.createPlan.mock.calls[0][1].parts[0];
    expect(part.start_local).toBe('2026-07-01T19:00');
    expect(part.start_tz).toBe('Asia/Tashkent');
    expect(part.start_tz_source).toBe('inferred');
  });

  it('sends a picked zone as confirmed, and a cleared one as floating', async () => {
    h.state.createPlan.mockResolvedValue(undefined);
    render(<AddToTripDialog open tripId={1} onClose={vi.fn()} />);
    await userEvent.click(screen.getByLabelText('Type'));
    await userEvent.click(await screen.findByRole('option', { name: /accommodation/i }));
    await userEvent.type(screen.getByLabelText(/^Title/), 'Test Hotel');
    fireEvent.change(screen.getByLabelText('Check-out'), { target: { value: '2026-07-03T10:00' } });
    const zones = screen.getAllByRole('combobox', { name: 'Time zone' });
    await userEvent.type(zones[0], 'Europe/Lisbon');
    await userEvent.type(zones[1], 'Europe/Lisbon');
    await userEvent.clear(zones[1]);
    await userEvent.click(screen.getByRole('button', { name: 'Add plan' }));
    const part = h.state.createPlan.mock.calls[0][1].parts[0];
    expect(part.start_tz).toBe('Europe/Lisbon');
    expect(part.start_tz_source).toBe('confirmed');
    expect(part.end_local).toBe('2026-07-03T10:00');
    expect(part.end_tz).toBe('');
    expect(part.end_tz_source).toBe('floating');
  });

  it("guesses a stay's check-out zone from the zone picked for its check-in", async () => {
    h.state.createPlan.mockResolvedValue(undefined);
    render(<AddToTripDialog open tripId={1} onClose={vi.fn()} />);
    await userEvent.click(screen.getByLabelText('Type'));
    await userEvent.click(await screen.findByRole('option', { name: /accommodation/i }));
    await userEvent.type(screen.getByLabelText(/^Title/), 'Test Hotel');
    fireEvent.change(screen.getByLabelText('Check-out'), { target: { value: '2026-07-03T10:00' } });
    const zones = screen.getAllByRole('combobox', { name: 'Time zone' });
    await userEvent.type(zones[0], 'Europe/Lisbon');
    expect(zones[1]).toHaveValue('Europe/Lisbon');
    await userEvent.click(screen.getByRole('button', { name: 'Add plan' }));
    const part = h.state.createPlan.mock.calls[0][1].parts[0];
    expect(part.end_tz).toBe('Europe/Lisbon');
    expect(part.end_tz_source).toBe('inferred');
  });

  it('carries the ticket number and cost (with currency) into the CreatePlanInput', async () => {
    h.state.createPlan.mockResolvedValue(undefined);
    render(<AddToTripDialog open tripId={1} onClose={vi.fn()} />);

    await userEvent.type(screen.getByLabelText(/Title/), 'Flight to Lisbon');
    await userEvent.type(screen.getByLabelText(/Ticket number/), 'E1234567890');
    await userEvent.type(screen.getByLabelText(/^Cost/), '250.5');
    await userEvent.type(screen.getByLabelText(/Currency/), 'gbp');
    await userEvent.click(screen.getByRole('button', { name: 'Add plan' }));

    const [, input] = h.state.createPlan.mock.calls[0];
    expect(input.ticket_number).toBe('E1234567890');
    expect(input.cost_amount).toBe(250.5);
    expect(input.cost_currency).toBe('GBP');
  });

  it('disables submit until a title is entered', async () => {
    render(<AddToTripDialog open tripId={1} onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Add plan' })).toBeDisabled();
    await userEvent.type(screen.getByLabelText(/Title/), 'Dinner');
    expect(screen.getByRole('button', { name: 'Add plan' })).toBeEnabled();
  });

  it('surfaces createPlan errors via setError', async () => {
    h.state.createPlan.mockRejectedValue(new Error('create failed'));
    render(<AddToTripDialog open tripId={1} onClose={vi.fn()} />);
    await userEvent.type(screen.getByLabelText(/Title/), 'X');
    await userEvent.click(screen.getByRole('button', { name: 'Add plan' }));
    expect(h.state.setError).toHaveBeenCalledWith('create failed');
  });

  it('builds a hotel plan (no flight ident, hotel field labels)', async () => {
    h.state.createPlan.mockResolvedValue(undefined);
    render(<AddToTripDialog open tripId={1} onClose={vi.fn()} />);

    // Switch the type to Accommodation — exercises the per-type label helpers
    // and the showEnd/isTransfer branches (hotel shows an end but is not a
    // transfer).
    await userEvent.click(screen.getByLabelText('Type'));
    await userEvent.click(await screen.findByRole('option', { name: /accommodation/i }));

    // Hotel-specific labels appear; flight ident field does not. A hotel isn't a
    // transfer, so there's no "To" label — the room is its own detail field now.
    expect(screen.getByLabelText('Place')).toBeInTheDocument();
    expect(screen.getByLabelText('Check-in')).toBeInTheDocument();
    expect(screen.getByLabelText('Check-out')).toBeInTheDocument();
    expect(screen.getByLabelText(/Room \/ pitch/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Flight number/)).not.toBeInTheDocument();

    await userEvent.type(screen.getByLabelText(/^Title/), 'Hotel Lisboa');
    await userEvent.type(screen.getByLabelText('Place'), 'Lobby');
    await userEvent.type(screen.getByLabelText(/Room \/ pitch/), 'Suite');
    await userEvent.type(screen.getByLabelText('Guests'), '2');
    await userEvent.type(screen.getByLabelText('Place address'), '1 Rua');
    await userEvent.click(screen.getByRole('button', { name: 'Add plan' }));

    const [, input] = h.state.createPlan.mock.calls[0];
    expect(input.type).toBe('hotel');
    expect(input.parts[0].flight).toBeUndefined();
    expect(input.parts[0].start_label).toBe('Lobby');
    // The room/guests land on the hotel detail, and the property name mirrors
    // the single "Place" (start_label) field rather than a duplicate input.
    expect(input.parts[0].hotel).toMatchObject({
      property_name: 'Lobby',
      room_type: 'Suite',
      guests: 2,
    });
  });

  it('accepts free-text Kind that was typed but never selected from the dropdown', async () => {
    h.state.createPlan.mockResolvedValue(undefined);
    render(<AddToTripDialog open tripId={1} onClose={vi.fn()} />);

    await userEvent.click(screen.getByLabelText('Type'));
    await userEvent.click(await screen.findByRole('option', { name: /accommodation/i }));

    await userEvent.type(screen.getByLabelText(/^Title/), 'Night by the loch');
    await userEvent.type(screen.getByLabelText('Place'), 'Loch Ness shore');
    await userEvent.type(screen.getByLabelText(/Kind/), 'Bivvy by the lake');
    await userEvent.click(screen.getByRole('button', { name: 'Add plan' }));

    const [, input] = h.state.createPlan.mock.calls[0];
    expect(input.parts[0].hotel).toMatchObject({ kind: 'Bivvy by the lake' });
  });

  it('builds a dining plan (single endpoint, no end field)', async () => {
    h.state.createPlan.mockResolvedValue(undefined);
    render(<AddToTripDialog open tripId={1} onClose={vi.fn()} />);

    await userEvent.click(screen.getByLabelText('Type'));
    await userEvent.click(await screen.findByRole('option', { name: /dining/i }));

    // Dining is single-point: only a Location/Time start, no "To" / arrival.
    expect(screen.getByLabelText('Location')).toBeInTheDocument();
    expect(screen.getByLabelText('Time')).toBeInTheDocument();
    expect(screen.queryByLabelText('To address')).not.toBeInTheDocument();

    await userEvent.type(screen.getByLabelText(/^Title/), 'Dinner at Belcanto');
    fireEvent.change(screen.getByLabelText(/Reservation name/), { target: { value: 'Page' } });
    fireEvent.change(screen.getByLabelText('Party size'), { target: { value: '4' } });
    await userEvent.click(screen.getByRole('button', { name: 'Add plan' }));

    const [, input] = h.state.createPlan.mock.calls[0];
    expect(input.type).toBe('dining');
    expect(input.parts[0].ends_at).toBeUndefined();
    expect(input.parts[0].dining).toMatchObject({ reservation_name: 'Page', party_size: 4 });
  });

  it('builds a train plan with operator/coach/seat detail', async () => {
    h.state.createPlan.mockResolvedValue(undefined);
    render(<AddToTripDialog open tripId={1} onClose={vi.fn()} />);

    await userEvent.click(screen.getByLabelText('Type'));
    await userEvent.click(await screen.findByRole('option', { name: /train/i }));

    // A train is a transfer (From/To) and exposes its own detail fields.
    expect(screen.getByLabelText('To')).toBeInTheDocument();
    expect(screen.getByLabelText(/Operator/)).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText(/^Title/), 'Eurostar');
    await userEvent.type(screen.getByLabelText(/Operator/), 'Eurostar');
    await userEvent.type(screen.getByLabelText(/Service no/), '9024');
    await userEvent.type(screen.getByLabelText('Coach'), '12');
    await userEvent.type(screen.getByLabelText('Seat'), '44');
    fireEvent.change(screen.getByLabelText('Class'), { target: { value: 'Standard' } });
    fireEvent.change(screen.getByLabelText('Platform'), { target: { value: '5' } });
    await userEvent.click(screen.getByRole('button', { name: 'Add plan' }));

    const [, input] = h.state.createPlan.mock.calls[0];
    expect(input.type).toBe('train');
    expect(input.parts[0].train).toMatchObject({
      operator: 'Eurostar',
      service_no: '9024',
      coach: '12',
      seat: '44',
      class: 'Standard',
      platform: '5',
    });
  });
});

describe('AddToTripDialog - manual tab field coverage', () => {
  it('edits confirmation ref, notes, supplier/contact and a transfer To address', async () => {
    h.state.createPlan.mockResolvedValue(undefined);
    render(<AddToTripDialog open tripId={1} onClose={vi.fn()} />);
    // Default type is flight (a transfer) → the "To address" field is shown.
    // Values are kept short: this types into many fields and userEvent is slow.
    await userEvent.type(screen.getByLabelText(/^Title/), 'BA');
    fireEvent.change(screen.getByLabelText('To'), { target: { value: 'Lisbon' } });
    await userEvent.type(screen.getByLabelText('To address'), 'LIS');
    await userEvent.type(screen.getByLabelText(/Confirmation ref/), 'REF42');
    await userEvent.type(screen.getByLabelText(/^Supplier/), 'BA');
    await userEvent.type(screen.getByLabelText(/Contact email/), 'a@b.co');
    await userEvent.type(screen.getByLabelText(/Contact phone/), '+1');
    await userEvent.type(screen.getByLabelText(/^Website/), 'b.co');
    await userEvent.type(screen.getByLabelText(/Notes/), 'seat');
    await userEvent.click(screen.getByRole('button', { name: 'Add plan' }));
    const [, input] = h.state.createPlan.mock.calls[0];
    expect(input.confirmation_ref).toBe('REF42');
    expect(input.notes).toBe('seat');
    expect(input.supplier_name).toBe('BA');
    expect(input.contact_email).toBe('a@b.co');
    expect(input.contact_phone).toBe('+1');
    expect(input.website).toBe('b.co');
    expect(input.parts[0].end_label).toBe('Lisbon');
    expect(input.parts[0].end_address).toBe('LIS');
  }, 30000);

  it('uses the per-type field labels for train, ground and excursion', async () => {
    render(<AddToTripDialog open tripId={1} onClose={vi.fn()} />);

    await userEvent.click(screen.getByLabelText('Type'));
    await userEvent.click(await screen.findByRole('option', { name: /train/i }));
    expect(screen.getByLabelText('From')).toBeInTheDocument();
    expect(screen.getByLabelText('To')).toBeInTheDocument();
    expect(screen.getByLabelText('Departs')).toBeInTheDocument();
    expect(screen.getByLabelText('Arrives')).toBeInTheDocument();

    await userEvent.click(screen.getByLabelText('Type'));
    // "ground transport" (not the looser /car|ground|transport/) so it can't
    // also match the "Car hire" option added alongside vehicle_hire.
    await userEvent.click(await screen.findByRole('option', { name: /ground transport/i }));
    expect(screen.getByLabelText('From')).toBeInTheDocument();

    await userEvent.click(screen.getByLabelText('Type'));
    await userEvent.click(await screen.findByRole('option', { name: /excursion|activity/i }));
    // Excursion is single-point → Location/Time labels, no end.
    expect(screen.getByLabelText('Location')).toBeInTheDocument();
    expect(screen.getByLabelText('Time')).toBeInTheDocument();
  });

  it('builds a ground plan with provider/vehicle/driver/passengers detail', async () => {
    h.state.createPlan.mockResolvedValue(undefined);
    render(<AddToTripDialog open tripId={1} onClose={vi.fn()} />);

    await userEvent.click(screen.getByLabelText('Type'));
    await userEvent.click(await screen.findByRole('option', { name: 'Ground transport' }));

    await userEvent.type(screen.getByLabelText(/^Title/), 'Transfer');
    // Set the detail fields atomically (fireEvent) to stay fast under coverage.
    fireEvent.change(screen.getByLabelText(/Provider/), { target: { value: 'Addison Lee' } });
    fireEvent.change(screen.getByLabelText(/Vehicle/), { target: { value: 'Saloon' } });
    fireEvent.change(screen.getByLabelText(/Driver/), { target: { value: 'Sam' } });
    fireEvent.change(screen.getByLabelText('Passengers'), { target: { value: '3' } });
    await userEvent.click(screen.getByRole('button', { name: 'Add plan' }));

    const [, input] = h.state.createPlan.mock.calls[0];
    expect(input.type).toBe('ground');
    expect(input.parts[0].ground).toMatchObject({
      provider: 'Addison Lee',
      vehicle: 'Saloon',
      driver: 'Sam',
      pax: 3,
    });
  });

  it('builds an excursion plan with provider and ticket count', async () => {
    h.state.createPlan.mockResolvedValue(undefined);
    render(<AddToTripDialog open tripId={1} onClose={vi.fn()} />);

    await userEvent.click(screen.getByLabelText('Type'));
    await userEvent.click(await screen.findByRole('option', { name: 'Excursion' }));

    await userEvent.type(screen.getByLabelText(/^Title/), 'Tour');
    fireEvent.change(screen.getByLabelText(/Provider/), { target: { value: 'City Tours' } });
    fireEvent.change(screen.getByLabelText('Tickets'), { target: { value: '5' } });
    await userEvent.click(screen.getByRole('button', { name: 'Add plan' }));

    const [, input] = h.state.createPlan.mock.calls[0];
    expect(input.type).toBe('excursion');
    expect(input.parts[0].excursion).toMatchObject({ provider: 'City Tours', ticket_count: 5 });
  });

  it('builds a vehicle hire plan with category/vehicle/transmission/fuel policy/mileage and excess/deposit detail', async () => {
    h.state.createPlan.mockResolvedValue(undefined);
    render(<AddToTripDialog open tripId={1} onClose={vi.fn()} />);

    await userEvent.click(screen.getByLabelText('Type'));
    await userEvent.click(await screen.findByRole('option', { name: 'Car hire' }));

    await userEvent.type(screen.getByLabelText(/^Title/), 'Hertz hire');
    fireEvent.change(screen.getByLabelText(/^Category/), { target: { value: 'Standard SUV' } });
    fireEvent.change(screen.getByLabelText(/^Vehicle/), {
      target: { value: 'VW Tiguan or similar' },
    });
    fireEvent.change(screen.getByLabelText(/Transmission/), { target: { value: 'Automatic' } });
    fireEvent.change(screen.getByLabelText(/Fuel policy/), { target: { value: 'Same to same' } });
    fireEvent.change(screen.getByLabelText(/Mileage/), { target: { value: 'Unlimited' } });
    fireEvent.change(screen.getByLabelText('Excess (optional)'), { target: { value: '1400' } });
    fireEvent.change(screen.getByLabelText('Excess currency'), { target: { value: 'eur' } });
    fireEvent.change(screen.getByLabelText('Deposit (optional)'), { target: { value: '250' } });
    fireEvent.change(screen.getByLabelText('Deposit currency'), { target: { value: 'gbp' } });
    await userEvent.click(screen.getByRole('button', { name: 'Add plan' }));

    const [, input] = h.state.createPlan.mock.calls[0];
    expect(input.type).toBe('vehicle_hire');
    expect(input.parts[0].vehicle_hire).toMatchObject({
      category: 'Standard SUV',
      vehicle: 'VW Tiguan or similar',
      transmission: 'Automatic',
      fuel_policy: 'Same to same',
      mileage: 'Unlimited',
      excess_amount: 1400,
      excess_currency: 'EUR',
      deposit_amount: 250,
      deposit_currency: 'GBP',
    });
  });

  it('leaves excess/deposit absent (not sent as 0) on a vehicle hire plan when never touched', async () => {
    h.state.createPlan.mockResolvedValue(undefined);
    render(<AddToTripDialog open tripId={1} onClose={vi.fn()} />);

    await userEvent.click(screen.getByLabelText('Type'));
    await userEvent.click(await screen.findByRole('option', { name: 'Car hire' }));

    await userEvent.type(screen.getByLabelText(/^Title/), 'Hertz hire');
    fireEvent.change(screen.getByLabelText(/^Category/), { target: { value: 'Economy' } });
    await userEvent.click(screen.getByRole('button', { name: 'Add plan' }));

    const [, input] = h.state.createPlan.mock.calls[0];
    expect(input.parts[0].vehicle_hire).toMatchObject({ category: 'Economy' });
    // Never sent as a literal 0 — the amount stays undefined so JSON.stringify
    // (the real network boundary) drops it, matching the "unstated, not zero"
    // wire contract.
    expect(input.parts[0].vehicle_hire?.excess_amount).toBeUndefined();
    expect(input.parts[0].vehicle_hire?.deposit_amount).toBeUndefined();
  });

  it('builds a parking plan, mirroring the car park name into the detail', async () => {
    h.state.createPlan.mockResolvedValue(undefined);
    render(<AddToTripDialog open tripId={1} onClose={vi.fn()} />);

    await userEvent.click(screen.getByLabelText('Type'));
    await userEvent.click(await screen.findByRole('option', { name: 'Parking' }));

    await userEvent.type(screen.getByLabelText(/^Title/), 'Test airport parking');
    await userEvent.type(screen.getByLabelText('Car park'), 'Test Long Stay 2');
    expect(screen.getByLabelText('Park')).toBeInTheDocument();
    expect(screen.getByLabelText('Collect')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/^Operator/), { target: { value: 'Test Parking Ltd' } });
    fireEvent.change(screen.getByLabelText(/^Terminal/), { target: { value: 'T9' } });
    fireEvent.change(screen.getByLabelText(/^Level, zone or bay/), { target: { value: 'Zone C' } });
    fireEvent.change(screen.getByLabelText(/^Entry code/), { target: { value: '0000' } });
    fireEvent.change(screen.getByLabelText(/^Vehicle registration/), {
      target: { value: 'te57 abc' },
    });
    await userEvent.click(screen.getByLabelText(/^Service/));
    await userEvent.click(await screen.findByRole('option', { name: 'Meet and greet' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add plan' }));

    const [, input] = h.state.createPlan.mock.calls[0];
    expect(input.type).toBe('parking');
    expect(input.parts[0].start_label).toBe('Test Long Stay 2');
    expect(input.parts[0].parking).toEqual({
      car_park: 'Test Long Stay 2',
      operator: 'Test Parking Ltd',
      terminal: 'T9',
      bay: 'Zone C',
      entry_code: '0000',
      service: 'Meet and greet',
      registration: 'TE57 ABC',
    });
  });

  it('builds point-in-time meeting and event plans (Location/Time labels, no detail block)', async () => {
    h.state.createPlan.mockResolvedValue(undefined);
    render(<AddToTripDialog open tripId={1} onClose={vi.fn()} />);

    // Meeting: single point (Location/Time), no per-type detail block.
    await userEvent.click(screen.getByLabelText('Type'));
    await userEvent.click(await screen.findByRole('option', { name: 'Meeting' }));
    expect(screen.getByLabelText('Location')).toBeInTheDocument();
    expect(screen.getByLabelText('Time')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/^Title/), 'Standup');
    await userEvent.click(screen.getByRole('button', { name: 'Add plan' }));
    expect(h.state.createPlan.mock.calls[0][1].type).toBe('meeting');

    h.state.createPlan.mockClear();

    // Event: likewise a single point in time.
    await userEvent.click(screen.getByLabelText('Type'));
    await userEvent.click(await screen.findByRole('option', { name: 'Event' }));
    expect(screen.getByLabelText('Location')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/^Title/), 'Keynote');
    await userEvent.click(screen.getByRole('button', { name: 'Add plan' }));
    expect(h.state.createPlan.mock.calls[0][1].type).toBe('event');
  });

  it('renders the ice cream stop with a reservation name and no ticket/supplier', async () => {
    render(<AddToTripDialog open tripId={1} onClose={vi.fn()} />);
    await userEvent.click(screen.getByLabelText('Type'));
    await userEvent.click(await screen.findByRole('option', { name: 'Ice cream' }));
    expect(screen.getByLabelText('Location')).toBeInTheDocument();
    expect(screen.getByLabelText('Time')).toBeInTheDocument();
    // An ice cream stop isn't a booking: its "confirmation" is the reservation
    // name, and the ticket-number/supplier section is hidden.
    expect(screen.getByLabelText(/Reservation name/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Ticket number')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Supplier/)).not.toBeInTheDocument();
  });

  it('surfaces a non-Error create failure by stringifying it', async () => {
    h.state.createPlan.mockRejectedValue('string fail');
    render(<AddToTripDialog open tripId={1} onClose={vi.fn()} />);
    await userEvent.type(screen.getByLabelText(/^Title/), 'X');
    await userEvent.click(screen.getByRole('button', { name: 'Add plan' }));
    expect(h.state.setError).toHaveBeenCalledWith('string fail');
  });
});

describe('AddToTripDialog - prefill', () => {
  it('pre-fills the manual form from a POI prefill and pins the coordinates on submit', async () => {
    h.state.createPlan.mockResolvedValue(undefined);
    render(
      <AddToTripDialog
        open
        tripId={1}
        onClose={vi.fn()}
        prefill={{
          type: 'excursion',
          title: 'Example Tower',
          startLabel: 'Example Tower',
          startAddress: 'Example Road',
          startLat: 51.501,
          startLon: -0.1245,
        }}
      />,
    );

    // Fields are seeded, including the type-specific "Location" label that
    // only appears for a point-in-time type like excursion.
    expect(screen.getByLabelText(/^Title/)).toHaveValue('Example Tower');
    expect(screen.getByLabelText('Location')).toHaveValue('Example Tower');
    expect(screen.getByLabelText(/Location address/)).toHaveValue('Example Road');

    await userEvent.click(screen.getByRole('button', { name: 'Add plan' }));

    expect(h.state.createPlan).toHaveBeenCalledTimes(1);
    const [tripId, input] = h.state.createPlan.mock.calls[0];
    expect(tripId).toBe(1);
    expect(input.type).toBe('excursion');
    expect(input.parts[0]).toMatchObject({
      start_lat: 51.501,
      start_lon: -0.1245,
      start_coords_pinned: true,
    });
  });

  it('leaves the manual form at its plain defaults when no prefill is given', () => {
    render(<AddToTripDialog open tripId={1} onClose={vi.fn()} />);
    expect(screen.getByLabelText(/^Title/)).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Add plan' })).toBeDisabled();
  });

  it('does not wipe a typed title when re-rendered with a content-identical prefill', async () => {
    // A caller passing an inline object literal hands us a new-but-equal prefill
    // reference on every re-render; the effect must key on content, not identity,
    // so an unrelated re-render mustn't overwrite what the user has typed.
    const prefill = {
      type: 'excursion' as const,
      title: 'Example Tower',
      startLabel: 'Example Tower',
      startAddress: 'Example Road',
      startLat: 51.501,
      startLon: -0.1245,
    };
    const { rerender } = render(
      <AddToTripDialog open tripId={1} onClose={vi.fn()} prefill={prefill} />,
    );

    const title = screen.getByLabelText(/^Title/);
    await userEvent.clear(title);
    await userEvent.type(title, 'My own title');
    expect(title).toHaveValue('My own title');

    // Fresh object, identical content — the seeding effect must be a no-op.
    rerender(<AddToTripDialog open tripId={1} onClose={vi.fn()} prefill={{ ...prefill }} />);
    expect(screen.getByLabelText(/^Title/)).toHaveValue('My own title');
  });
});

describe('AddToTripDialog - confirm step date preview', () => {
  // The confirm step reads its proposals from the store (ingestProposals),
  // populated once `ingest` resolves — drive the real Paste flow rather than
  // reaching into the module, so this exercises the same path a user hits.
  async function reachConfirmStep(proposal: ProposedPlan) {
    h.state.ingest.mockResolvedValue(undefined);
    h.state.ingestProposals = [proposal];
    render(<AddToTripDialog open tripId={1} onClose={vi.fn()} />);
    await userEvent.click(screen.getByRole('tab', { name: 'Paste text' }));
    await userEvent.type(screen.getByLabelText('Confirmation text'), 'a hire confirmation');
    await userEvent.click(screen.getByRole('button', { name: 'Extract plan' }));
    await screen.findByRole('heading', { name: 'Confirm extracted plans' });
  }

  it("shows a vehicle_hire proposal's Pickup and Return dates, not hotel check-in/out wording", async () => {
    await reachConfirmStep({
      type: 'vehicle_hire',
      title: 'Hire car',
      confirmation_ref: '',
      ticket_number: '',
      notes: '',
      cost_currency: '',
      supplier_name: '',
      contact_email: '',
      contact_phone: '',
      website: '',
      confidence: 1,
      parts: [
        {
          id: 1,
          plan_id: 1,
          type: 'vehicle_hire',
          seq: 0,
          starts_at: '2026-09-09T15:30:00Z',
          ends_at: '2026-09-11T14:00:00Z',
          start_tz: 'UTC',
          end_tz: 'UTC',
          start_label: 'Geneva Airport',
          start_address: '',
          end_label: 'Lyon Part-Dieu',
          end_address: '',
          status: 'planned',
          effective_at: '2026-09-09T15:30:00Z',
        },
      ],
    } as ProposedPlan);

    expect(screen.getByText(/Pickup Wed 9 Sept/)).toBeInTheDocument();
    expect(screen.getByText(/Return Fri 11 Sept/)).toBeInTheDocument();
    expect(screen.queryByText(/Check in/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Check out/)).not.toBeInTheDocument();
  });

  it("still shows a hotel proposal's Check in/Check out dates (unchanged)", async () => {
    await reachConfirmStep({
      type: 'hotel',
      title: 'Hotel Lisboa',
      confirmation_ref: '',
      ticket_number: '',
      notes: '',
      cost_currency: '',
      supplier_name: '',
      contact_email: '',
      contact_phone: '',
      website: '',
      confidence: 1,
      parts: [
        {
          id: 2,
          plan_id: 2,
          type: 'hotel',
          seq: 0,
          starts_at: '2026-10-12T15:00:00Z',
          ends_at: '2026-10-15T10:00:00Z',
          start_tz: 'UTC',
          end_tz: 'UTC',
          start_label: 'Hotel Lisboa',
          start_address: '',
          end_label: '',
          end_address: '',
          status: 'planned',
          effective_at: '2026-10-12T15:00:00Z',
        },
      ],
    } as ProposedPlan);

    expect(screen.getByText(/Check in Mon 12 Oct/)).toBeInTheDocument();
    expect(screen.getByText(/Check out Thu 15 Oct/)).toBeInTheDocument();
  });
});
