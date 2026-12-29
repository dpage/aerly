import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const h = vi.hoisted(() => ({ exportMyData: vi.fn(), setError: vi.fn() }));

vi.mock('../api/client', () => ({ api: { exportMyData: h.exportMyData } }));
vi.mock('../state/store', () => ({
  useStore: (sel: (s: Record<string, unknown>) => unknown) =>
    sel({
      setError: h.setError,
      me: { id: 1 },
      users: [
        { id: 1, username: 'me', name: 'Test User' },
        { id: 2, username: 'friend', name: 'Test Friend' },
        { id: 3, username: 'stranger', name: 'Test Stranger' },
      ],
      friendships: [{ friend_id: 2, status: 'accepted' }],
    }),
}));

import DataExportSection from './DataExportSection';

const button = () => screen.getByRole('button', { name: 'Download your data' });
const ownerSelect = () => screen.getByRole('combobox', { name: 'Trip owner' });
const shareSelect = () => screen.getByRole('combobox', { name: 'Shared with me as' });

/** Toggles options in a multiple select, then closes it. */
async function toggle(select: HTMLElement, ...names: string[]) {
  await userEvent.click(select);
  for (const name of names) {
    await userEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name }));
  }
  await userEvent.keyboard('{Escape}');
}

beforeEach(() => {
  vi.clearAllMocks();
  h.exportMyData.mockResolvedValue(undefined);
});

describe('DataExportSection', () => {
  it('exports only my own trips by default, with no share filter to set', async () => {
    render(<DataExportSection />);
    expect(ownerSelect()).toHaveTextContent('Me');
    expect(shareSelect()).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(button());
    expect(h.exportMyData).toHaveBeenCalledWith({ from: '', to: '', owner: ['me'], share: [] });
  });

  it('offers accepted friends, but not other users, as owners', async () => {
    render(<DataExportSection />);
    await userEvent.click(ownerSelect());
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Me',
      'Anyone',
      'Test Friend',
    ]);
  });

  it('sends the dates, owners and share types chosen', async () => {
    render(<DataExportSection />);
    await toggle(ownerSelect(), 'Test Friend');
    expect(ownerSelect()).toHaveTextContent('Me, Test Friend');
    expect(shareSelect()).toHaveTextContent('Any');
    await toggle(shareSelect(), 'Passenger', 'Editor');
    expect(shareSelect()).toHaveTextContent('Editor, Passenger');
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-01-01' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-31' } });
    await userEvent.click(button());
    expect(h.exportMyData).toHaveBeenCalledWith({
      from: '2026-01-01',
      to: '2026-12-31',
      owner: ['me', '2'],
      share: ['passenger', 'editor'],
    });
  });

  it('keeps Anyone separate from named owners', async () => {
    render(<DataExportSection />);
    await toggle(ownerSelect(), 'Anyone');
    expect(ownerSelect()).toHaveTextContent(/^Anyone$/);
    await toggle(ownerSelect(), 'Test Friend');
    expect(ownerSelect()).toHaveTextContent(/^Test Friend$/);
    await toggle(ownerSelect(), 'Test Friend');
    expect(ownerSelect()).toHaveTextContent(/^Me$/);
  });

  it('drops the share filter when only my own trips are left', async () => {
    render(<DataExportSection />);
    await toggle(ownerSelect(), 'Test Friend');
    await toggle(shareSelect(), 'Viewer');
    await toggle(ownerSelect(), 'Test Friend');
    expect(shareSelect()).toHaveTextContent('Any');
    await userEvent.click(button());
    expect(h.exportMyData).toHaveBeenCalledWith({ from: '', to: '', owner: ['me'], share: [] });
  });

  it('will not send a range that ends before it starts', () => {
    render(<DataExportSection />);
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-02-01' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-01-01' } });
    expect(screen.getByText('This is before the From date.')).toBeInTheDocument();
    expect(button()).toBeDisabled();
  });

  it('is busy during a download and reports a failure', async () => {
    let fail: (e: Error) => void = () => {};
    h.exportMyData.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    render(<DataExportSection />);
    await userEvent.click(button());
    expect(screen.getByRole('button', { name: 'Preparing…' })).toBeDisabled();
    fail(new Error('no luck'));
    expect(await screen.findByRole('button', { name: 'Download your data' })).toBeEnabled();
    expect(h.setError).toHaveBeenCalledWith('no luck');
  });
});
