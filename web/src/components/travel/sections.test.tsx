import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

import type { Filters, GettingAround, Headline, PlaceRow } from '../../lib/travel/figures';
import type { PreparedTrip } from '../../lib/travel/prepare';
import type { DaysPerCountry } from '../../lib/travel/presence';
import FilterBar from './FilterBar';
import HeadlineTiles from './HeadlineTiles';
import { deltaText } from './format';
import YearChart from './YearChart';
import PlacesSection from './PlacesSection';
import GettingAroundSection from './GettingAroundSection';
import StaysSection from './StaysSection';
import DaysPerCountrySection from './DaysPerCountrySection';

const TODAY = '2026-12-17';

function filterBar(filters: Filters) {
  const onChange = vi.fn();
  render(<FilterBar filters={filters} today={TODAY} onChange={onChange} />);
  return onChange;
}

async function choosePeriod(label: string) {
  await userEvent.click(screen.getByRole('combobox', { name: 'Period' }));
  await userEvent.click(screen.getByRole('option', { name: label }));
}

describe('FilterBar', () => {
  const base: Filters = { period: 'thisYear', when: 'past', search: '' };

  it('picks a named period', async () => {
    const onChange = filterBar(base);
    await choosePeriod('Last 12 months');
    expect(onChange).toHaveBeenCalledWith({ ...base, period: 'last12' });
  });

  it('starts custom dates from the period showing, or this year when it is open', async () => {
    let onChange = filterBar(base);
    await choosePeriod('Custom dates');
    expect(onChange).toHaveBeenCalledWith({
      ...base,
      period: { from: '2026-01-01', to: '2026-12-17' },
    });
    document.body.innerHTML = '';
    onChange = filterBar({ ...base, period: 'all' });
    await choosePeriod('Custom dates');
    expect(onChange).toHaveBeenCalledWith({
      ...base,
      period: { from: '2026-01-01', to: '2026-12-17' },
    });
    document.body.innerHTML = '';
    onChange = filterBar({ ...base, period: 'all', when: 'upcoming' });
    await choosePeriod('Custom dates');
    expect(onChange).toHaveBeenCalledWith({
      ...base,
      when: 'upcoming',
      period: { from: '2026-12-18', to: '2026-12-31' },
    });
  });

  it('edits custom dates, ignoring a cleared field', () => {
    const period = { from: '2026-01-01', to: '2026-06-30' };
    const onChange = filterBar({ ...base, period });
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-02-01' } });
    expect(onChange).toHaveBeenCalledWith({ ...base, period: { ...period, from: '2026-02-01' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-07-31' } });
    expect(onChange).toHaveBeenCalledWith({ ...base, period: { ...period, to: '2026-07-31' } });
    onChange.mockClear();
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '' } });
    expect(onChange).not.toHaveBeenCalled();
  });

  it('moves last year to everything ahead when switching to upcoming', async () => {
    let onChange = filterBar({ ...base, period: 'lastYear' });
    await userEvent.click(screen.getByRole('button', { name: 'Upcoming' }));
    expect(onChange).toHaveBeenCalledWith({ ...base, when: 'upcoming', period: 'all' });
    document.body.innerHTML = '';
    onChange = filterBar({ ...base, when: 'upcoming' });
    await userEvent.click(screen.getByRole('button', { name: 'Past' }));
    expect(onChange).toHaveBeenCalledWith({ ...base, when: 'past' });
    onChange.mockClear();
    // Clicking the selected button again leaves it selected.
    await userEvent.click(screen.getByRole('button', { name: 'Upcoming' }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('offers the upcoming periods only', async () => {
    filterBar({ ...base, when: 'upcoming' });
    await userEvent.click(screen.getByRole('combobox', { name: 'Period' }));
    const names = screen.getAllByRole('option').map((o) => o.textContent);
    expect(names).toEqual(['This year', 'Next 12 months', 'Everything ahead', 'Custom dates']);
  });
});

const HEADLINE: Headline = {
  trips: 3,
  nights: 10,
  noAccommodationNights: 1,
  days: 13,
  countries: 2,
  cities: 4,
  miles: 1500,
};

describe('HeadlineTiles', () => {
  it('words a change', () => {
    expect(deltaText(5, 3, 'on 2025')).toBe('+2 on 2025');
    expect(deltaText(3, 5, 'on 2025')).toBe('−2 on 2025');
    expect(deltaText(3, 3, 'on 2025')).toBe('Same as 2025');
  });

  it('shows each figure with its change and the nights with nothing booked', () => {
    render(
      <HeadlineTiles
        headline={HEADLINE}
        previous={{ headline: { ...HEADLINE, miles: 1000, trips: 3 }, label: 'on 2025' }}
      />,
    );
    expect(
      within(screen.getByTestId('tile-miles')).getByText('+500 mi on 2025'),
    ).toBeInTheDocument();
    expect(within(screen.getByTestId('tile-miles')).getByText('2,414 km')).toBeInTheDocument();
    expect(within(screen.getByTestId('tile-trips')).getByText('Same as 2025')).toBeInTheDocument();
    expect(screen.getByText('1 night with no accommodation recorded')).toBeInTheDocument();
  });
});

describe('YearChart', () => {
  const years = [
    { year: 2025, nights: 4, trips: 1, countries: 1, miles: 600 },
    { year: 2026, nights: 0, trips: 0, countries: 0, miles: 0 },
  ];

  it('switches measure and reports the year clicked', async () => {
    const onSelect = vi.fn();
    render(<YearChart years={years} selectedYear={2025} onSelectYear={onSelect} />);
    expect(screen.getByRole('button', { name: '2025: 4 nights' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Trips' }));
    expect(screen.getByRole('button', { name: '2025: 1 trip' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Countries' }));
    expect(screen.getByRole('button', { name: '2025: 1 country' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '2026: 0 countries' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Distance' }));
    // Clicking the chosen measure again keeps it.
    await userEvent.click(screen.getByRole('button', { name: 'Distance' }));
    await userEvent.click(screen.getByRole('button', { name: '2026: 0 mi' }));
    expect(onSelect).toHaveBeenCalledWith(2026);
  });
});

function trip(id: number, name: string, spanStart: string): PreparedTrip {
  return { id, name, parts: [], spanStart, spanEnd: spanStart, visits: [] };
}

function place(over: Partial<PlaceRow>): PlaceRow {
  return {
    key: 'fr',
    name: 'France',
    countryCode: 'fr',
    trips: 1,
    nights: 0,
    lastVisit: '2025-01-01',
    tripIds: [1],
    ...over,
  };
}

describe('PlacesSection', () => {
  const tripById = new Map([
    [1, trip(1, 'Synthetic One', '2025-01-01')],
    [2, trip(2, 'Synthetic Two', '2026-02-01')],
  ]);
  const places = {
    countries: [
      place({
        key: 'fr',
        name: 'France',
        trips: 2,
        nights: 1,
        lastVisit: '2026-02-01',
        tripIds: [1, 2],
      }),
      place({ key: 'it', name: 'Italy', countryCode: 'it', trips: 1, nights: 5 }),
    ],
    cities: [],
  };

  const names = () =>
    screen
      .getAllByRole('row')
      .slice(1)
      .map((r) => r.querySelector('td')?.textContent)
      .filter((t) => t);

  it('sorts by any column, and opens and closes a row', async () => {
    render(
      <MemoryRouter>
        <PlacesSection places={places} tripById={tripById} />
      </MemoryRouter>,
    );
    expect(names()).toEqual(['France', 'Italy']);
    await userEvent.click(screen.getByText('Nights'));
    expect(names()).toEqual(['Italy', 'France']);
    await userEvent.click(screen.getByText('Nights'));
    expect(names()).toEqual(['France', 'Italy']);
    await userEvent.click(screen.getByText('Place'));
    expect(names()).toEqual(['France', 'Italy']);
    await userEvent.click(screen.getByText('Place'));
    expect(names()).toEqual(['Italy', 'France']);

    await userEvent.click(screen.getByText('France'));
    expect(screen.getByRole('link', { name: 'Synthetic Two' })).toHaveAttribute('href', '/trips/2');
    expect(screen.getByText('1 Feb 2026', { selector: 'span' })).toBeInTheDocument();
    await userEvent.click(screen.getByText('France'));
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: 'Synthetic Two' })).not.toBeInTheDocument(),
    );

    await userEvent.click(screen.getByRole('tab', { name: 'Cities (0)' }));
    expect(screen.getByText('No places recorded in this period.')).toBeInTheDocument();
  });
});

function gettingAround(over: Partial<GettingAround['flights']> = {}): GettingAround {
  const none = { count: 0, miles: 0 };
  return {
    modes: {
      flight: { count: 2, miles: 700 },
      train: { count: 1, miles: 250 },
      ground: none,
      vehicle_hire: none,
    },
    flights: {
      minutes: 150,
      airports: 3,
      mostVisited: { iata: 'LHR', count: 2 },
      airlines: 1,
      mostAirline: { code: 'BA', count: 2 },
      longest: { ident: 'BA304', origin: 'LHR', dest: 'CDG', miles: 215 },
      earthLaps: 0.5,
      ...over,
    },
  };
}

describe('GettingAroundSection', () => {
  it('lists the ways used and opens the flight details', async () => {
    render(<GettingAroundSection data={gettingAround()} />);
    expect(screen.getByText('Train')).toBeInTheDocument();
    expect(screen.queryByText('Car hire')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show flight details' }));
    expect(screen.getByText('2h 30m')).toBeInTheDocument();
    expect(screen.getByText('BA304 · LHR → CDG · 215 mi')).toBeInTheDocument();
    expect(screen.getByText('LHR (2 visits)')).toBeInTheDocument();
    expect(screen.getByText('BA (2 flights)')).toBeInTheDocument();
    expect(screen.getByText('0.5 laps')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Hide flight details' }));
    await waitFor(() => expect(screen.queryByText('2h 30m')).not.toBeInTheDocument());
  });

  it('copes with flights it knows little about', async () => {
    render(
      <GettingAroundSection
        data={gettingAround({ mostVisited: null, mostAirline: null, longest: null, earthLaps: 0 })}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Show flight details' }));
    expect(screen.getAllByText('None')).toHaveLength(3);
    expect(screen.queryByText('Around the Earth')).not.toBeInTheDocument();
  });

  it('says when there were no journeys', () => {
    const data = gettingAround();
    data.modes.flight = { count: 0, miles: 0 };
    data.modes.train = { count: 0, miles: 0 };
    render(<GettingAroundSection data={data} />);
    expect(screen.getByText('No journeys recorded in this period.')).toBeInTheDocument();
  });
});

describe('StaysSection', () => {
  it('shows nights by kind, the most stayed and the longest stay', () => {
    render(
      <MemoryRouter>
        <StaysSection
          stays={{
            byKind: [{ kind: 'Hotel', nights: 4 }],
            mostStayed: { name: 'Test Lodge', nights: 4 },
            longest: {
              name: 'Test Lodge',
              nights: 1,
              tripId: 9,
              from: '2026-03-01',
              to: '2026-03-01',
            },
          }}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText('4 nights')).toBeInTheDocument();
    expect(screen.getByText('Test Lodge (4 nights)')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Test Lodge' })).toHaveAttribute('href', '/trips/9');
    expect(screen.getByText(/1 night from 1 Mar 2026/)).toBeInTheDocument();
  });

  it('says when there was no accommodation', () => {
    render(<StaysSection stays={{ byKind: [], mostStayed: null, longest: null }} />);
    expect(screen.getByText('No accommodation recorded in this period.')).toBeInTheDocument();
  });
});

describe('DaysPerCountrySection', () => {
  const range = { from: '2026-01-01', to: '2026-12-31' };
  const days: DaysPerCountry = {
    countries: [{ code: 'fr', name: 'France', days: 3 }],
    unknownDays: 2,
    inferredDays: 0,
    rows: [],
  };

  it('lists days, the days with no location and a Schengen count over the limit', () => {
    render(
      <DaysPerCountrySection
        days={days}
        range={range}
        schengen={{
          asAt: { date: '2026-12-31', count: 40 },
          peak: { date: '2026-06-01', count: 95 },
          over: true,
          unknownDays: 3,
          inferredDays: 0,
        }}
      />,
    );
    expect(screen.getByText('No location recorded')).toBeInTheDocument();
    expect(
      screen.getByText(/not legal or tax advice: a missing plan makes the count wrong/),
    ).toBeInTheDocument();
    const check = screen.getByTestId('schengen-check');
    expect(check).toHaveTextContent('40 of 90 days in the 180 days to 31 Dec 2026');
    expect(check).toHaveTextContent('95 days, on 1 Jun 2026. That is over the 90-day limit.');
    expect(screen.getByTestId('schengen-unknown')).toHaveTextContent(
      '3 days of your trips in these 180 days have no location recorded, so the count may be too low.',
    );
  });

  it('says when one day in the Schengen window has no location, and nothing when none do', () => {
    const { rerender } = render(
      <DaysPerCountrySection
        days={days}
        range={range}
        schengen={{
          asAt: { date: '2026-12-31', count: 10 },
          peak: { date: '2026-12-31', count: 10 },
          over: false,
          unknownDays: 1,
          inferredDays: 0,
        }}
      />,
    );
    expect(screen.getByTestId('schengen-unknown')).toHaveTextContent(
      '1 day of your trips in these 180 days has no location recorded',
    );
    rerender(
      <DaysPerCountrySection
        days={days}
        range={range}
        schengen={{
          asAt: { date: '2026-12-31', count: 10 },
          peak: { date: '2026-12-31', count: 10 },
          over: false,
          unknownDays: 0,
          inferredDays: 0,
        }}
      />,
    );
    expect(screen.queryByTestId('schengen-unknown')).not.toBeInTheDocument();
    expect(screen.queryByTestId('schengen-inferred')).not.toBeInTheDocument();
    expect(screen.queryByTestId('days-inferred')).not.toBeInTheDocument();
  });

  it('says how many days were inferred, in the table and the Schengen count', () => {
    const { rerender } = render(
      <DaysPerCountrySection
        days={{ ...days, inferredDays: 4 }}
        range={range}
        schengen={{
          asAt: { date: '2026-12-31', count: 10 },
          peak: { date: '2026-12-31', count: 10 },
          over: false,
          unknownDays: 0,
          inferredDays: 3,
        }}
      />,
    );
    expect(screen.getByTestId('days-inferred')).toHaveTextContent(
      '4 days are inferred rather than recorded; the CSV marks which.',
    );
    expect(screen.getByTestId('schengen-inferred')).toHaveTextContent(
      '3 days of the 10 are inferred rather than recorded.',
    );
    rerender(
      <DaysPerCountrySection
        days={{ ...days, inferredDays: 1 }}
        range={range}
        schengen={{
          asAt: { date: '2026-12-31', count: 10 },
          peak: { date: '2026-12-31', count: 10 },
          over: false,
          unknownDays: 0,
          inferredDays: 1,
        }}
      />,
    );
    expect(screen.getByTestId('days-inferred')).toHaveTextContent('1 day is inferred');
    expect(screen.getByTestId('schengen-inferred')).toHaveTextContent(
      '1 day of the 10 is inferred',
    );
  });

  it('leaves out the Schengen check with no Schengen days, and says when there are no days', () => {
    render(
      <DaysPerCountrySection
        days={{ countries: [], unknownDays: 0, inferredDays: 0, rows: [] }}
        range={range}
        schengen={{
          asAt: { date: '2026-12-31', count: 0 },
          peak: { date: '2026-01-01', count: 0 },
          over: false,
          unknownDays: 0,
          inferredDays: 0,
        }}
      />,
    );
    expect(screen.getByText('No days recorded in this period.')).toBeInTheDocument();
    expect(screen.queryByTestId('schengen-check')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Download CSV' })).not.toBeInTheDocument();
  });
});
