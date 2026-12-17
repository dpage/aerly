let names: Intl.DisplayNames | null = null;

/** A country's English name from its ISO 3166-1 alpha-2 code ("fr" gives
 * "France"); the upper-cased code for one the browser cannot name. */
export function countryName(code: string): string {
  const upper = code.toUpperCase();
  try {
    names ??= new Intl.DisplayNames(['en-GB'], { type: 'region' });
    const name = names.of(upper);
    return name && name !== upper && name !== 'Unknown Region' ? name : upper;
  } catch {
    return upper;
  }
}
