import { currentMonth, monthRange, shiftMonth } from './usage.service';

describe('usage months (Lagos billing calendar)', () => {
  it('uses Lagos time for the current month', () => {
    // 23:30 UTC on 31 Jan is already 00:30 on 1 Feb in Lagos (UTC+1)
    expect(currentMonth(new Date('2026-01-31T23:30:00Z'))).toBe('2026-02');
    expect(currentMonth(new Date('2026-01-31T22:30:00Z'))).toBe('2026-01');
  });

  it('shifts across year boundaries', () => {
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(shiftMonth('2026-05', -13)).toBe('2025-04');
  });

  it('covers the whole month in Lagos time, end-exclusive', () => {
    const r = monthRange('2026-02');
    expect(r.gte.toISOString()).toBe('2026-01-31T23:00:00.000Z');
    expect(r.lt.toISOString()).toBe('2026-02-28T23:00:00.000Z');
  });
});
