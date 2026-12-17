import { describe, expect, it } from 'vitest';

import { countryName } from './countries';

describe('countryName', () => {
  it('names a country in British English', () => {
    expect(countryName('gb')).toBe('United Kingdom');
    expect(countryName('FR')).toBe('France');
  });

  it('falls back to the code for one it cannot name', () => {
    expect(countryName('zz')).toBe('ZZ');
    expect(countryName('not a code')).toBe('NOT A CODE');
  });
});
