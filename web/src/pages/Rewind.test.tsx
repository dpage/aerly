import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

import { setViewerZone } from '../lib/time';
import { rewindSample } from '../test/rewind-fixtures';

const h = vi.hoisted(() => ({
  travelHistory: vi.fn(),
  svgToPng: vi.fn(),
  shareImage: vi.fn(),
  state: { me: null as { hide_maps?: boolean } | null, setNotice: vi.fn(), setError: vi.fn() },
}));
vi.mock('../api/client', () => ({ api: { travelHistory: h.travelHistory } }));
vi.mock('../lib/share-image', () => ({ svgToPng: h.svgToPng, shareImage: h.shareImage }));
vi.mock('../state/store', () => ({
  useStore: (sel: (s: typeof h.state) => unknown) => sel(h.state),
}));

import Rewind from './Rewind';

const outlines = { ok: true, json: () => Promise.resolve({ features: [] }) };
const fetchMock = vi.fn();

function Where() {
  const { pathname, search } = useLocation();
  return (
    <>
      <div>AT {pathname + search}</div>
      <Link to="/history/rewind/2026">Open</Link>
    </>
  );
}

function open(year = '2026') {
  return render(
    <MemoryRouter initialEntries={[`/history/rewind/${year}`]}>
      <Routes>
        <Route path="/history/rewind/:year" element={<Rewind />} />
        <Route path="*" element={<Where />} />
      </Routes>
    </MemoryRouter>,
  );
}

const card = () => screen.getByRole('group').getAttribute('aria-label');
const press = (key: string, over = {}) => fireEvent.keyDown(document, { key, ...over });
const button = (name: string) => screen.getByRole('button', { name });

beforeEach(() => {
  h.travelHistory.mockReset().mockResolvedValue(rewindSample());
  h.svgToPng.mockReset().mockResolvedValue(new Blob(['png']));
  h.shareImage.mockReset().mockResolvedValue('shared');
  h.state.me = { hide_maps: false };
  h.state.setNotice.mockReset();
  h.state.setError.mockReset();
  fetchMock.mockReset().mockResolvedValue(outlines);
  vi.stubGlobal('fetch', fetchMock);
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-17T12:00:00Z') });
  setViewerZone('Europe/London');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setViewerZone(null);
});

describe('Rewind', () => {
  it('shows a spinner, then the first card with its content as text', async () => {
    open();
    expect(screen.getByRole('progressbar', { name: 'Loading your Rewind' })).toBeInTheDocument();
    await screen.findByRole('group');
    expect(card()).toBe('Distance, card 1 of 6');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Aerly Rewind 2026');
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(
      'The distance you covered in 2026',
    );
  });

  it('moves with the arrow, Home and End keys, stopping at the ends', async () => {
    open();
    await screen.findByRole('group');
    press('ArrowLeft');
    expect(card()).toBe('Distance, card 1 of 6');
    press('ArrowRight');
    expect(card()).toBe('Year on year, card 2 of 6');
    press('ArrowRight', { altKey: true });
    press('a');
    expect(card()).toBe('Year on year, card 2 of 6');
    press('End');
    press('ArrowRight');
    expect(card()).toBe('All time, card 6 of 6');
    press('Home');
    expect(card()).toBe('Distance, card 1 of 6');
  });

  it('moves with the buttons', async () => {
    open();
    await screen.findByRole('group');
    expect(button('Previous card')).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(button('Next card'));
    fireEvent.click(button('Next card'));
    fireEvent.click(button('Previous card'));
    expect(card()).toBe('Year on year, card 2 of 6');
    fireEvent.click(button('All time'));
    expect(button('All time')).toHaveAttribute('aria-current', 'true');
    expect(button('Next card')).toHaveAttribute('aria-disabled', 'true');
  });

  it('follows a drag, changing card only when it goes far enough', async () => {
    open();
    await screen.findByRole('group');
    const area = screen.getByTestId('rewind-swipe');
    // jsdom has no PointerEvent, so build one from a mouse event.
    const point = (type: string, clientX: number, isPrimary = true) =>
      act(() => {
        const e = new MouseEvent(type, { clientX, bubbles: true });
        area.dispatchEvent(Object.assign(e, { isPrimary }));
      });
    const drag = (to: number, end = 'pointerup') => {
      point('pointerdown', 200);
      point('pointermove', to);
      point(end, to);
    };
    point('pointermove', 90);
    point('pointerup', 90);
    expect(card()).toContain('card 1');
    drag(180);
    drag(80, 'pointercancel');
    expect(card()).toContain('card 1');
    drag(80);
    expect(card()).toContain('card 2');
    drag(320);
    expect(card()).toContain('card 1');
    point('pointerdown', 200);
    point('pointermove', 170);
    expect(screen.getByRole('group')).toHaveStyle({ transform: 'translateX(-30px)' });
    point('pointermove', 20, false);
    point('pointerup', 20, false);
    expect(screen.getByRole('group')).toHaveStyle({ transform: 'translateX(-30px)' });
  });

  it('shares the card showing as an image', async () => {
    open();
    await screen.findByRole('group');
    press('ArrowRight');
    fireEvent.click(button('Share'));
    fireEvent.click(button('Preparing…'));
    expect(await screen.findByRole('button', { name: 'Share' })).toBeInTheDocument();
    expect(h.svgToPng).toHaveBeenCalledOnce();
    expect(h.svgToPng).toHaveBeenCalledWith(screen.getByTestId('rewind-card-compare'), 1080, 1920);
    const [file, title] = h.shareImage.mock.calls[0] as [File, string];
    expect(file.name).toBe('aerly-rewind-2026-year-on-year.png');
    expect(title).toBe('Aerly Rewind 2026');
    expect(h.state.setNotice).not.toHaveBeenCalled();
  });

  it('says when the image was downloaded instead, and when it failed', async () => {
    h.shareImage.mockResolvedValue('downloaded');
    open();
    await screen.findByRole('group');
    fireEvent.click(button('Share'));
    await waitFor(() =>
      expect(h.state.setNotice).toHaveBeenCalledWith({
        message: 'Image saved to your downloads.',
        severity: 'success',
      }),
    );
    h.svgToPng.mockRejectedValue(new Error('Could not draw the card.'));
    fireEvent.click(await screen.findByRole('button', { name: 'Share' }));
    await waitFor(() => expect(h.state.setError).toHaveBeenCalledWith('Could not draw the card.'));
  });

  it('holds back sharing the map until its outlines arrive', async () => {
    let arrive: (v: unknown) => void = () => undefined;
    fetchMock.mockReturnValue(new Promise((r) => (arrive = r)));
    open();
    await screen.findByRole('group');
    fireEvent.click(button('Places visited'));
    expect(button('Share')).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(button('Share'));
    expect(h.svgToPng).not.toHaveBeenCalled();
    arrive(outlines);
    expect(await screen.findByTestId('rewind-map')).toBeInTheDocument();
    expect(button('Share')).toHaveAttribute('aria-disabled', 'false');
  });

  it('shows the places without a map when the outlines fail', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500 });
    open();
    await screen.findByRole('group');
    fireEvent.click(button('Places visited'));
    await waitFor(() => expect(button('Share')).toHaveAttribute('aria-disabled', 'false'));
    expect(screen.queryByTestId('rewind-map')).toBeNull();
  });

  it('leaves the map out, and its outlines alone, when maps are hidden', async () => {
    h.state.me = { hide_maps: true };
    open();
    await screen.findByRole('group');
    expect(card()).toBe('Distance, card 1 of 5');
    expect(screen.queryByRole('button', { name: 'Places visited' })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('links the summary to the full year', async () => {
    h.state.me = null;
    open();
    await screen.findByRole('group');
    fireEvent.click(button('Year summary'));
    fireEvent.click(screen.getByRole('link', { name: 'See 2026 in full' }));
    expect(screen.getByText('AT /history?year=2026')).toBeInTheDocument();
  });

  it('closes to travel history when opened by its address', async () => {
    open();
    await screen.findByRole('group');
    press('Escape');
    expect(screen.getByText('AT /history')).toBeInTheDocument();
  });

  it('closes to wherever it was opened from', async () => {
    render(
      <MemoryRouter initialEntries={['/trips/7']}>
        <Routes>
          <Route path="/history/rewind/:year" element={<Rewind />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('link', { name: 'Open' }));
    await screen.findByRole('group');
    fireEvent.click(button('Close'));
    expect(await screen.findByText('AT /trips/7')).toBeInTheDocument();
  });

  it.each(['1999', 'abcd'])('says so when there is nothing for %s', async (year) => {
    open(year);
    expect(await screen.findByRole('alert')).toHaveTextContent('There are no trips');
    fireEvent.click(button('Close'));
    expect(screen.getByText('AT /history')).toBeInTheDocument();
  });

  it('shows the error when the request fails, and ignores one after leaving', async () => {
    h.travelHistory.mockRejectedValue(new Error('server down'));
    const { unmount } = open();
    expect(await screen.findByRole('alert')).toHaveTextContent('server down');
    unmount();
    open().unmount();
    await act(() => Promise.resolve());
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
