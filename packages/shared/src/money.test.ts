import { describe, expect, it } from 'vitest';
import { formatNaira, nairaToKobo } from './money';

describe('money', () => {
  it('converts naira to kobo', () => {
    expect(nairaToKobo(10_000)).toBe(1_000_000);
  });
  it('formats kobo as naira', () => {
    expect(formatNaira(2_500_000)).toBe('₦25,000');
  });
});
