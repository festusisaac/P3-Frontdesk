/**
 * Pure availability maths (§8.1, §8.2) — no database, so it is easy to unit test.
 */
import { isoWeekday } from '../common/time';

export interface Interval {
  start: number; // epoch ms
  end: number;
}

export interface ResourceDay {
  id: string;
  name: string;
  /** Working windows for the day, already converted to UTC */
  windows: Interval[];
  /** Existing active bookings (incl. buffer) and blackouts */
  busy: Interval[];
  /** Bookings already on this day — used to pick the least-busy person */
  load: number;
}

export interface SlotCandidate {
  start: number;
  end: number;
  resourceId: string;
  resourceName: string;
}

const overlaps = (a: Interval, b: Interval) => a.start < b.end && b.start < a.end;

/**
 * §8.2: walk each resource's free time in `stepMin` steps; a slot fits when duration + buffer
 * fits inside a working window without touching a busy block. Drops slots before `earliest`.
 * Returns one candidate per start time, choosing the least-busy resource for it.
 */
export function freeSlots(opts: {
  resources: ResourceDay[];
  durationMin: number;
  bufferMin: number;
  earliest: number;
  stepMin?: number;
}): SlotCandidate[] {
  const step = (opts.stepMin ?? 15) * 60_000;
  const length = (opts.durationMin + opts.bufferMin) * 60_000;
  const byStart = new Map<number, SlotCandidate & { load: number }>();

  for (const r of opts.resources) {
    for (const w of r.windows) {
      // Align to the step grid from the window start
      for (let t = w.start; t + length <= w.end; t += step) {
        if (t < opts.earliest) continue;
        const slot = { start: t, end: t + length };
        if (r.busy.some((b) => overlaps(slot, b))) continue;
        const current = byStart.get(t);
        if (!current || r.load < current.load) {
          byStart.set(t, { ...slot, resourceId: r.id, resourceName: r.name, load: r.load });
        }
      }
    }
  }
  return [...byStart.values()].sort((a, b) => a.start - b.start).map(({ load: _load, ...s }) => s);
}

/** Up to `max` items spread evenly across the list (first and last always included). */
export function spread<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  if (max <= 1) return items.slice(0, max);
  const picked = new Set<number>();
  for (let i = 0; i < max; i++) picked.add(Math.round((i * (items.length - 1)) / (max - 1)));
  return [...picked].sort((a, b) => a - b).map((i) => items[i]!);
}

export interface RatePlanLike {
  id: string;
  nightlyPriceKobo: number;
  validFrom: Date | null;
  validTo: Date | null;
  weekdays: number[];
  priority: number;
}

/**
 * §8.1: the nightly rate for one date — highest priority wins among plans valid that night
 * (date range + weekday). Ties go to the plan with the narrowest date range. Null = no price set.
 */
export function priceForNight(plans: RatePlanLike[], isoDate: string): number | null {
  const day = new Date(`${isoDate}T00:00:00.000Z`).getTime();
  const wd = isoWeekday(isoDate);
  const span = (p: RatePlanLike) =>
    (p.validTo?.getTime() ?? 8.64e15) - (p.validFrom?.getTime() ?? -8.64e15);
  const valid = plans
    .filter((p) => (!p.validFrom || p.validFrom.getTime() <= day) && (!p.validTo || p.validTo.getTime() >= day))
    .filter((p) => p.weekdays.length === 0 || p.weekdays.includes(wd))
    .sort((a, b) => b.priority - a.priority || span(a) - span(b));
  return valid[0]?.nightlyPriceKobo ?? null;
}

/** §8.1: rooms_left = total_units − max over each night of units_booked */
export function roomsLeft(totalUnits: number, bookedPerNight: number[]): number {
  return Math.max(0, totalUnits - Math.max(0, ...bookedPerNight));
}
