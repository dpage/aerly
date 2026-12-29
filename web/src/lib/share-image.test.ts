import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { shareImage, svgToPng } from './share-image';

const file = new File(['png'], 'card.png', { type: 'image/png' });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('svgToPng', () => {
  let src = '';
  let loads = true;

  beforeEach(() => {
    loads = true;
    vi.stubGlobal(
      'Image',
      class {
        onload = () => undefined;
        onerror = () => undefined;
        set src(value: string) {
          src = value;
          queueMicrotask(() => (loads ? this.onload() : this.onerror()));
        }
      },
    );
  });

  const svg = () => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    el.setAttribute('width', '100%');
    return el;
  };

  it('draws a copy at the size asked for, leaving the original alone', async () => {
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as never);
    const png = new Blob(['png']);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => cb(png));
    const el = svg();
    await expect(svgToPng(el, 1080, 1920)).resolves.toBe(png);
    expect(drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 1080, 1920);
    expect(decodeURIComponent(src)).toContain('width="1080" height="1920"');
    expect(el.getAttribute('width')).toBe('100%');
  });

  it('fails when the card cannot be drawn or saved', async () => {
    loads = false;
    await expect(svgToPng(svg(), 1, 1)).rejects.toThrow('Could not draw the card.');
    loads = true;
    const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb) => cb(null));
    await expect(svgToPng(svg(), 1, 1)).rejects.toThrow('Could not draw the card.');
    context.mockReturnValue({ drawImage: vi.fn() } as never);
    await expect(svgToPng(svg(), 1, 1)).rejects.toThrow('Could not save the card.');
  });
});

describe('shareImage', () => {
  const click = vi.fn();
  const share = vi.fn();

  beforeEach(() => {
    click.mockReset();
    share.mockReset();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(click);
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:card', revokeObjectURL: vi.fn() });
    vi.stubGlobal('navigator', { canShare: () => true, share });
  });

  it('uses the share sheet where files can be shared', async () => {
    share.mockResolvedValue(undefined);
    await expect(shareImage(file, 'Title')).resolves.toBe('shared');
    expect(share).toHaveBeenCalledWith({ files: [file], title: 'Title' });
    expect(click).not.toHaveBeenCalled();
  });

  it('does nothing more when the share sheet is closed', async () => {
    share.mockRejectedValue(new DOMException('', 'AbortError'));
    await expect(shareImage(file, 'Title')).resolves.toBe('cancelled');
    expect(click).not.toHaveBeenCalled();
  });

  it('downloads when the browser refuses to share or cannot', async () => {
    share.mockRejectedValue(new DOMException('', 'NotAllowedError'));
    await expect(shareImage(file, 'Title')).resolves.toBe('downloaded');
    vi.stubGlobal('navigator', {});
    await expect(shareImage(file, 'Title')).resolves.toBe('downloaded');
    expect(click).toHaveBeenCalledTimes(2);
  });

  it('passes on any other failure', async () => {
    share.mockRejectedValue(new Error('broken'));
    await expect(shareImage(file, 'Title')).rejects.toThrow('broken');
  });
});
