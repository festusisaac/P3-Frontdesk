import { freeSlots, priceForNight, roomsLeft, spread } from './availability.engine';

const at = (hhmm: string) => new Date(`2027-01-05T${hhmm}:00Z`).getTime();

describe('freeSlots (§8.2)', () => {
  const base = { id: 'ada', name: 'Ada', windows: [{ start: at('09:00'), end: at('12:00') }], busy: [], load: 0 };

  it('walks 15-minute steps and fits duration + buffer before the window end', () => {
    const slots = freeSlots({ resources: [base], durationMin: 60, bufferMin: 15, earliest: 0 });
    expect(slots[0]!.start).toBe(at('09:00'));
    expect(slots[slots.length - 1]!.start).toBe(at('10:45')); // 10:45 + 75 min = 12:00
    expect(slots).toHaveLength(8);
  });

  it('never overlaps a busy block (which already includes its buffer)', () => {
    const r = { ...base, busy: [{ start: at('10:00'), end: at('11:00') }] };
    const starts = freeSlots({ resources: [r], durationMin: 30, bufferMin: 0, earliest: 0 }).map((s) => s.start);
    expect(starts).toEqual([at('09:00'), at('09:15'), at('09:30'), at('11:00'), at('11:15'), at('11:30')]);
  });

  it('drops slots before the booking lead time', () => {
    const slots = freeSlots({ resources: [base], durationMin: 60, bufferMin: 0, earliest: at('10:30') });
    expect(slots[0]!.start).toBe(at('10:30'));
  });

  it('gives each start time to the least-busy resource', () => {
    const busyAda = { ...base, load: 3 };
    const tunde = { ...base, id: 'tunde', name: 'Tunde', load: 1 };
    const slots = freeSlots({ resources: [busyAda, tunde], durationMin: 60, bufferMin: 0, earliest: 0 });
    expect(new Set(slots.map((s) => s.resourceId))).toEqual(new Set(['tunde']));
  });
});

describe('spread', () => {
  it('keeps first and last and spaces the rest', () => {
    expect(spread([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], 6)).toEqual([1, 3, 5, 7, 9, 11]);
    expect(spread([1, 2], 6)).toEqual([1, 2]);
  });
});

describe('priceForNight (§8.1)', () => {
  const plan = (o: Partial<Parameters<typeof priceForNight>[0][number]>) => ({
    id: Math.random().toString(),
    nightlyPriceKobo: 0,
    validFrom: null,
    validTo: null,
    weekdays: [],
    priority: 0,
    ...o,
  });
  const weekday = plan({ nightlyPriceKobo: 4_500_000, weekdays: [1, 2, 3, 4, 7] });
  const weekend = plan({ nightlyPriceKobo: 5_500_000, weekdays: [5, 6], priority: 1 });
  const festive = plan({
    nightlyPriceKobo: 8_000_000,
    validFrom: new Date('2026-12-20T00:00:00Z'),
    validTo: new Date('2027-01-02T00:00:00Z'),
    priority: 5,
  });

  it('applies weekday and weekend rates per night', () => {
    expect(priceForNight([weekday, weekend], '2027-01-05')).toBe(4_500_000); // Tuesday
    expect(priceForNight([weekday, weekend], '2027-01-08')).toBe(5_500_000); // Friday
  });
  it('lets a higher-priority seasonal plan win inside its dates', () => {
    expect(priceForNight([weekday, weekend, festive], '2026-12-25')).toBe(8_000_000);
    expect(priceForNight([weekday, weekend, festive], '2027-01-05')).toBe(4_500_000);
  });
  it('returns null when no plan covers the night', () => {
    expect(priceForNight([weekend], '2027-01-05')).toBeNull();
  });
});

describe('roomsLeft', () => {
  it('is limited by the busiest night', () => {
    expect(roomsLeft(8, [2, 7, 3])).toBe(1);
    expect(roomsLeft(3, [])).toBe(3);
    expect(roomsLeft(3, [5])).toBe(0);
  });
});
