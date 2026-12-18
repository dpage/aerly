import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';

import type { PlanPart } from '../api/types';
import PartDetailBlock from './PartDetailBlock';

function part(over: Partial<PlanPart> = {}): PlanPart {
  return {
    id: 1,
    plan_id: 1,
    type: 'hotel',
    seq: 0,
    starts_at: '2026-10-12T15:00:00Z',
    start_tz: 'Europe/London',
    end_tz: 'Europe/London',
    start_label: '',
    end_label: '',
    start_address: '',
    end_address: '',
    status: 'planned',
    effective_at: '2026-10-12T15:00:00Z',
    ...over,
  };
}

/** A vehicle_hire part seeded with a given (possibly partial) hire detail —
 * the omitted optional money fields default to absent (not zero), matching
 * how the API only sends them when the source actually stated a figure. */
function hirePart(hire: Partial<PlanPart['vehicle_hire']> = {}): PlanPart {
  return part({
    type: 'vehicle_hire',
    vehicle_hire: {
      category: '',
      vehicle: '',
      transmission: '',
      fuel_policy: '',
      mileage: '',
      ...hire,
    },
  });
}

describe('PartDetailBlock PlaceSection', () => {
  it('renders From/To labels and addresses for a transfer', () => {
    render(
      <PartDetailBlock
        part={part({
          type: 'ground',
          start_label: 'Home',
          start_address: '1 Acacia Ave',
          end_label: 'LHR',
          end_address: 'Heathrow T5',
        })}
      />,
    );
    expect(screen.getByText('Where')).toBeInTheDocument();
    expect(screen.getByText('From')).toBeInTheDocument();
    expect(screen.getByText('Home')).toBeInTheDocument();
    expect(screen.getByText('1 Acacia Ave')).toBeInTheDocument();
    expect(screen.getByText('To')).toBeInTheDocument();
    expect(screen.getByText('LHR')).toBeInTheDocument();
    expect(screen.getByText('Heathrow T5')).toBeInTheDocument();
  });

  it('shows a single "Address" (not Start/End) for a single-location plan', () => {
    render(<PartDetailBlock part={part({ type: 'dining', start_address: 'Rua Augusta 1' })} />);
    expect(screen.getByText('Address')).toBeInTheDocument();
    expect(screen.getByText('Rua Augusta 1')).toBeInTheDocument();
    // No transfer-style or "Start address" wording for a single venue.
    expect(screen.queryByText('Start address')).not.toBeInTheDocument();
    expect(screen.queryByText('From')).not.toBeInTheDocument();
    expect(screen.queryByText('To')).not.toBeInTheDocument();
  });

  it('falls back to the hotel detail address when the part has no start_address', () => {
    render(
      <PartDetailBlock
        part={part({
          type: 'hotel',
          start_address: '',
          hotel: { property_name: 'X', address: '5 Rua', phone: '', room_type: '', kind: '' },
        })}
      />,
    );
    expect(screen.getByText('Address')).toBeInTheDocument();
    expect(screen.getByText('5 Rua')).toBeInTheDocument();
  });

  it('collapses the whole Where section when there is no location at all', () => {
    render(<PartDetailBlock part={part({ type: 'hotel', hotel: undefined })} />);
    expect(screen.queryByText('Where')).not.toBeInTheDocument();
    expect(screen.queryByText('Address')).not.toBeInTheDocument();
  });
});

describe('PartDetailBlock TypeSection', () => {
  it('renders hotel fields', () => {
    render(
      <PartDetailBlock
        part={part({
          type: 'hotel',
          hotel: {
            property_name: 'Hotel Lisboa',
            address: '1 Rua',
            phone: '+351 1',
            room_type: 'Suite',
            kind: 'Hotel',
            guests: 2,
          },
        })}
      />,
    );
    expect(screen.getByText('Accommodation')).toBeInTheDocument();
    expect(screen.getByText('Hotel Lisboa')).toBeInTheDocument();
    expect(screen.getByText('Suite')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
  });

  it('renders a campsite as accommodation, with its kind and pitch', () => {
    render(
      <PartDetailBlock
        part={part({
          type: 'hotel',
          hotel: {
            property_name: 'Test Campsite',
            address: '',
            phone: '',
            room_type: 'Grass pitch',
            kind: 'Campsite',
          },
        })}
      />,
    );
    expect(screen.getByText('Accommodation')).toBeInTheDocument();
    expect(screen.getByText('Kind')).toBeInTheDocument();
    expect(screen.getByText('Campsite')).toBeInTheDocument();
    expect(screen.getByText('Name')).toBeInTheDocument();
    expect(screen.getByText('Test Campsite')).toBeInTheDocument();
    expect(screen.getByText('Room / pitch')).toBeInTheDocument();
    expect(screen.getByText('Grass pitch')).toBeInTheDocument();
  });

  it('renders ground transport fields', () => {
    render(
      <PartDetailBlock
        part={part({
          type: 'ground',
          ground: {
            provider: 'Addison Lee',
            phone: '+44 20',
            vehicle: 'Saloon',
            driver: 'Sam',
            pax: 3,
          },
        })}
      />,
    );
    expect(screen.getByText('Ground transport')).toBeInTheDocument();
    expect(screen.getByText('Addison Lee')).toBeInTheDocument();
    expect(screen.getByText('Sam')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
  });

  it('renders train fields', () => {
    render(
      <PartDetailBlock
        part={part({
          type: 'train',
          train: {
            operator: 'Eurostar',
            service_no: '9024',
            class: 'Standard',
            coach: '12',
            seat: '34A',
            platform: '5',
          },
        })}
      />,
    );
    expect(screen.getByText('Train')).toBeInTheDocument();
    expect(screen.getByText('Eurostar')).toBeInTheDocument();
    expect(screen.getByText('34A')).toBeInTheDocument();
  });

  it('renders dining fields', () => {
    render(
      <PartDetailBlock
        part={part({
          type: 'dining',
          dining: { reservation_name: 'Page', party_size: 4, phone: '+1 555' },
        })}
      />,
    );
    expect(screen.getByText('Dining')).toBeInTheDocument();
    expect(screen.getByText('Page')).toBeInTheDocument();
    expect(screen.getByText('4')).toBeInTheDocument();
  });

  it('renders excursion fields', () => {
    render(
      <PartDetailBlock
        part={part({
          type: 'excursion',
          excursion: { provider: 'City Tours', ticket_count: 5 },
        })}
      />,
    );
    expect(screen.getByText('Excursion')).toBeInTheDocument();
    expect(screen.getByText('City Tours')).toBeInTheDocument();
    expect(screen.getByText('5')).toBeInTheDocument();
  });

  it('renders meeting fields', () => {
    render(
      <PartDetailBlock
        part={part({
          type: 'meeting',
          meeting: { location: 'Room 4B', organiser: 'Dana', platform: 'Zoom' },
        })}
      />,
    );
    expect(screen.getByText('Meeting')).toBeInTheDocument();
    expect(screen.getByText('Room 4B')).toBeInTheDocument();
    expect(screen.getByText('Dana')).toBeInTheDocument();
    expect(screen.getByText('Zoom')).toBeInTheDocument();
  });

  it('renders event fields', () => {
    render(
      <PartDetailBlock
        part={part({
          type: 'event',
          event: {
            performer: 'Adele',
            category: 'Concert',
            venue_area: 'Floor B',
            url: 'https://tix.example/e',
          },
        })}
      />,
    );
    expect(screen.getByText('Event')).toBeInTheDocument();
    expect(screen.getByText('Adele')).toBeInTheDocument();
    expect(screen.getByText('Concert')).toBeInTheDocument();
    expect(screen.getByText('Floor B')).toBeInTheDocument();
    expect(screen.getByText('https://tix.example/e')).toBeInTheDocument();
  });

  it('collapses the whole Dining section when all its fields are empty', () => {
    render(
      <PartDetailBlock
        part={part({
          type: 'dining',
          dining: { reservation_name: '', party_size: undefined, phone: '' },
        })}
      />,
    );
    // Every value Row collapses to null, so the section header collapses too —
    // an empty heading with nothing under it is never shown.
    expect(screen.queryByText('Dining')).not.toBeInTheDocument();
    expect(screen.queryByText('Reservation')).not.toBeInTheDocument();
    expect(screen.queryByText('Party size')).not.toBeInTheDocument();
    expect(screen.queryByText('Phone')).not.toBeInTheDocument();
  });

  it('collapses every hotel row when its fields are empty', () => {
    render(
      <PartDetailBlock
        part={part({
          type: 'hotel',
          hotel: {
            property_name: '',
            address: '',
            phone: '',
            room_type: '',
            kind: '',
            guests: undefined,
          },
        })}
      />,
    );
    expect(screen.queryByText('Accommodation')).not.toBeInTheDocument();
    expect(screen.queryByText('Kind')).not.toBeInTheDocument();
    expect(screen.queryByText('Name')).not.toBeInTheDocument();
    expect(screen.queryByText('Room / pitch')).not.toBeInTheDocument();
    expect(screen.queryByText('Guests')).not.toBeInTheDocument();
  });

  it('collapses every ground row when its fields are empty', () => {
    render(
      <PartDetailBlock
        part={part({
          type: 'ground',
          ground: { provider: '', phone: '', vehicle: '', driver: '', pax: undefined },
        })}
      />,
    );
    expect(screen.queryByText('Ground transport')).not.toBeInTheDocument();
    expect(screen.queryByText('Provider')).not.toBeInTheDocument();
    expect(screen.queryByText('Driver')).not.toBeInTheDocument();
    expect(screen.queryByText('Passengers')).not.toBeInTheDocument();
  });

  it('collapses every train row when its fields are empty', () => {
    render(
      <PartDetailBlock
        part={part({
          type: 'train',
          train: { operator: '', service_no: '', class: '', coach: '', seat: '', platform: '' },
        })}
      />,
    );
    expect(screen.queryByText('Train')).not.toBeInTheDocument();
    expect(screen.queryByText('Operator')).not.toBeInTheDocument();
    expect(screen.queryByText('Platform')).not.toBeInTheDocument();
  });

  it('collapses every excursion row when its fields are empty', () => {
    render(
      <PartDetailBlock
        part={part({
          type: 'excursion',
          excursion: { provider: '', ticket_count: undefined },
        })}
      />,
    );
    expect(screen.queryByText('Excursion')).not.toBeInTheDocument();
    expect(screen.queryByText('Provider')).not.toBeInTheDocument();
    expect(screen.queryByText('Tickets')).not.toBeInTheDocument();
  });

  it('collapses every meeting row when its fields are empty', () => {
    render(
      <PartDetailBlock
        part={part({ type: 'meeting', meeting: { location: '', organiser: '', platform: '' } })}
      />,
    );
    expect(screen.queryByText('Meeting')).not.toBeInTheDocument();
    expect(screen.queryByText('Location')).not.toBeInTheDocument();
    expect(screen.queryByText('Organiser')).not.toBeInTheDocument();
    expect(screen.queryByText('Platform')).not.toBeInTheDocument();
  });

  it('collapses every event row when its fields are empty', () => {
    render(
      <PartDetailBlock
        part={part({
          type: 'event',
          event: { performer: '', category: '', venue_area: '', url: '' },
        })}
      />,
    );
    expect(screen.queryByText('Event')).not.toBeInTheDocument();
    expect(screen.queryByText('Performer')).not.toBeInTheDocument();
    expect(screen.queryByText('Category')).not.toBeInTheDocument();
    expect(screen.queryByText('Link')).not.toBeInTheDocument();
  });

  it('renders vehicle hire fields, including each money field in its own currency', () => {
    render(
      <PartDetailBlock
        part={hirePart({
          category: 'Standard SUV',
          vehicle: 'VW Tiguan or similar',
          transmission: 'Automatic',
          fuel_policy: 'Same to same',
          mileage: 'Unlimited',
          excess_amount: 1400,
          excess_currency: 'EUR',
          deposit_amount: 250,
          deposit_currency: 'GBP',
        })}
      />,
    );
    expect(screen.getByText('Car hire')).toBeInTheDocument();
    expect(screen.getByText('Standard SUV')).toBeInTheDocument();
    expect(screen.getByText('VW Tiguan or similar')).toBeInTheDocument();
    expect(screen.getByText('Automatic')).toBeInTheDocument();
    expect(screen.getByText('Same to same')).toBeInTheDocument();
    expect(screen.getByText('Unlimited')).toBeInTheDocument();
    // Each amount is formatted in its OWN currency, not a shared/plan currency.
    expect(screen.getByText(/€1,?400/)).toBeInTheDocument();
    expect(screen.getByText(/£250/)).toBeInTheDocument();
  });

  it('renders a parking part with every stated field and skips blank ones', () => {
    render(
      <PartDetailBlock
        part={{
          ...hirePart(),
          type: 'parking',
          vehicle_hire: undefined,
          parking: {
            car_park: 'Test Long Stay 2',
            operator: 'Test Parking Ltd',
            terminal: '',
            bay: 'Zone C',
            entry_code: '0000',
            service: 'Meet and greet',
            registration: 'TE57 ABC',
          },
        }}
      />,
    );
    expect(screen.getByText('Parking')).toBeInTheDocument();
    for (const v of [
      'Test Long Stay 2',
      'Test Parking Ltd',
      'Zone C',
      '0000',
      'Meet and greet',
      'TE57 ABC',
    ]) {
      expect(screen.getByText(v)).toBeInTheDocument();
    }
    expect(screen.queryByText('Terminal')).not.toBeInTheDocument();
  });

  it('renders a genuine zero excess as £0.00, distinct from an unstated excess', () => {
    render(
      <PartDetailBlock
        part={hirePart({ category: 'Economy', excess_amount: 0, excess_currency: 'GBP' })}
      />,
    );
    expect(screen.getByText('Excess')).toBeInTheDocument();
    expect(screen.getByText('£0.00')).toBeInTheDocument();
  });

  it('omits the Excess/Deposit rows entirely when unstated (not "£0")', () => {
    render(<PartDetailBlock part={hirePart({ category: 'Economy' })} />);
    expect(screen.getByText('Car hire')).toBeInTheDocument();
    expect(screen.getByText('Economy')).toBeInTheDocument();
    expect(screen.queryByText('Excess')).not.toBeInTheDocument();
    expect(screen.queryByText('Deposit')).not.toBeInTheDocument();
    expect(screen.queryByText(/£0/)).not.toBeInTheDocument();
  });

  it('collapses the whole vehicle hire section when every field is empty', () => {
    render(<PartDetailBlock part={hirePart()} />);
    expect(screen.queryByText('Car hire')).not.toBeInTheDocument();
    expect(screen.queryByText('Category')).not.toBeInTheDocument();
    expect(screen.queryByText('Vehicle')).not.toBeInTheDocument();
  });

  it('renders no type section when no detail object is populated', () => {
    render(<PartDetailBlock part={part({ type: 'flight', start_label: 'LHR' })} />);
    expect(screen.getByText('Where')).toBeInTheDocument();
    expect(screen.queryByText('Accommodation')).not.toBeInTheDocument();
    expect(screen.queryByText('Train')).not.toBeInTheDocument();
  });
});
