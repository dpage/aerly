/** SVG text neither wraps nor shrinks by itself, so the cards estimate how
 * wide a string will be. The estimate runs slightly wide for the system fonts
 * the app uses, so that text stays inside its box on any of them. */

const NARROW = /[iljtfrI.,:;'’!|()\s-]/;
const WIDE = /[mwMW%@&]/;

function charWidth(ch: string): number {
  // Chinese, Japanese and Korean characters fill the whole square.
  if (ch.codePointAt(0)! >= 0x2e80) return 1;
  if (NARROW.test(ch)) return 0.36;
  if (WIDE.test(ch)) return 0.92;
  if (ch !== ch.toLowerCase()) return 0.7;
  return 0.58;
}

export function textWidth(text: string, size: number): number {
  return [...text].reduce((w, ch) => w + charWidth(ch), 0) * size;
}

/** Cut a string to a width, ending it with an ellipsis if anything went. */
export function truncate(text: string, size: number, width: number): string {
  if (textWidth(text, size) <= width) return text;
  const chars = [...text];
  // The whole string is too wide, so this stops before the end of it.
  let used = charWidth('…');
  let kept = 0;
  while ((used += charWidth(chars[kept])) * size <= width) kept += 1;
  return `${chars.slice(0, kept).join('').trimEnd()}…`;
}

/** The largest size, up to `size` and no smaller than `min`, at which the
 * string fits the width. */
export function fitSize(text: string, size: number, min: number, width: number): number {
  return Math.max(min, Math.min(size, Math.floor(width / textWidth(text, 1))));
}

/** Break a string into lines that fit the width; at most `maxLines`, the last
 * one ending with an ellipsis when there was more. */
export function wrap(text: string, size: number, width: number, maxLines = Infinity): string[] {
  const lines: string[] = [];
  for (const word of text.split(' ')) {
    const last = lines[lines.length - 1];
    if (last !== undefined && textWidth(`${last} ${word}`, size) <= width) {
      lines[lines.length - 1] = `${last} ${word}`;
    } else {
      lines.push(word);
    }
  }
  if (lines.length <= maxLines) return lines.map((l) => truncate(l, size, width));
  const kept = lines.slice(0, maxLines);
  const rest = lines.slice(maxLines - 1).join(' ');
  kept[maxLines - 1] = truncate(rest, size, width);
  return kept;
}
