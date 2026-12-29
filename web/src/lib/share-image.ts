/** Turning an on-screen SVG into a picture and handing it to the device's
 * share sheet. All of it happens in the browser: nothing is uploaded. */

/** Draw an SVG to a PNG of the given size. The SVG must be self-contained
 * (inline attributes only), because it is drawn away from the page. */
export async function svgToPng(svg: SVGSVGElement, width: number, height: number): Promise<Blob> {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  // Firefox draws nothing for an SVG image without a size in pixels.
  copy.setAttribute('width', String(width));
  copy.setAttribute('height', String(height));
  const source = new XMLSerializer().serializeToString(copy);
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('Could not draw the card.'));
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`;
  });
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not draw the card.');
  context.drawImage(image, 0, 0, width, height);
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Could not save the card.'))),
      'image/png',
    );
  });
}

function downloadFile(file: File): void {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export type ShareImageOutcome = 'shared' | 'downloaded' | 'cancelled';

/** Share a picture through the device's share sheet, or download it where the
 * browser cannot share files. */
export async function shareImage(file: File, title: string): Promise<ShareImageOutcome> {
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title });
      return 'shared';
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      // Closing the sheet is a choice, not a failure.
      if (name === 'AbortError') return 'cancelled';
      // The browser may refuse if drawing outlasted the tap that asked for it.
      if (name !== 'NotAllowedError') throw err;
    }
  }
  downloadFile(file);
  return 'downloaded';
}
