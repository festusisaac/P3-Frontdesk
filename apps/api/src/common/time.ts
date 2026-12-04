import { addDays, differenceInCalendarDays, parseISO } from 'date-fns';
import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';

/**
 * Time helpers (§8.4). Instants are stored in UTC; the business works in its own time zone.
 * Hotel nights are plain dates, represented as Date at 00:00 UTC (what Prisma uses for @db.Date).
 */

export const WEEKDAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type WeekdayKey = (typeof WEEKDAY_KEYS)[number];

/** "2026-12-05" → Date(2026-12-05T00:00:00Z) for @db.Date columns. */
export function dateOnly(isoDate: string): Date {
  return new Date(`${isoDate}T00:00:00.000Z`);
}

/** Date from a @db.Date column → "2026-12-05". */
export function toIsoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Local calendar date of an instant in the tenant's zone. */
export function localDate(instant: Date, tz: string): string {
  return formatInTimeZone(instant, tz, 'yyyy-MM-dd');
}

export function localTime(instant: Date, tz: string): string {
  return formatInTimeZone(instant, tz, 'HH:mm');
}

/** "10:00 AM" style label for customers. */
export function friendlyTime(instant: Date, tz: string): string {
  return formatInTimeZone(instant, tz, 'h:mm a');
}

/** "Sat 5 Dec" */
export function friendlyDate(instant: Date, tz: string): string {
  return formatInTimeZone(instant, tz, 'EEE d MMM');
}

export function friendlyDateOnly(isoDate: string): string {
  return formatInTimeZone(dateOnly(isoDate), 'UTC', 'EEE d MMM yyyy');
}

/** Local date + "HH:mm" in the tenant zone → UTC instant. */
export function zonedToUtc(isoDate: string, hhmm: string, tz: string): Date {
  return fromZonedTime(`${isoDate}T${hhmm}:00`, tz);
}

/** ISO weekday 1 (Mon) … 7 (Sun) of a calendar date. */
export function isoWeekday(isoDate: string): number {
  const d = dateOnly(isoDate).getUTCDay();
  return d === 0 ? 7 : d;
}

export function weekdayKey(isoDate: string): WeekdayKey {
  return WEEKDAY_KEYS[isoWeekday(isoDate) - 1]!;
}

export function addIsoDays(isoDate: string, days: number): string {
  return toIsoDate(addDays(dateOnly(isoDate), days));
}

/** Nights of a stay [checkIn, checkOut): 5→8 Dec gives 5, 6, 7 Dec (§8.1). */
export function stayNights(checkIn: string, checkOut: string): string[] {
  const n = differenceInCalendarDays(parseISO(checkOut), parseISO(checkIn));
  return Array.from({ length: Math.max(0, n) }, (_, i) => addIsoDays(checkIn, i));
}

export function minutesToHHmm(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}

export function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h! * 60 + m!;
}

/** Is `instant` inside the tenant's weekly hours? Empty config = always open. */
export function isWithinWeeklyHours(
  hours: Partial<Record<WeekdayKey, { open: string; close: string }[]>> | null | undefined,
  instant: Date,
  tz: string,
): boolean {
  if (!hours || Object.keys(hours).length === 0) return true;
  const date = localDate(instant, tz);
  const windows = hours[weekdayKey(date)] ?? [];
  const now = hhmmToMinutes(localTime(instant, tz));
  return windows.some((w) => now >= hhmmToMinutes(w.open) && now < hhmmToMinutes(w.close));
}

/** Short human summary of weekly hours for the AI prompt, e.g. "Mon–Fri 09:00–19:00; Sat 10:00–18:00; Sun closed". */
export function hoursSummary(hours: Partial<Record<WeekdayKey, { open: string; close: string }[]>> | null | undefined) {
  if (!hours || Object.keys(hours).length === 0) return 'not set';
  const label = (k: WeekdayKey) => k[0]!.toUpperCase() + k.slice(1);
  const fmt = (k: WeekdayKey) => {
    const w = hours[k] ?? [];
    return w.length ? w.map((x) => `${x.open}–${x.close}`).join(', ') : 'closed';
  };
  const parts: string[] = [];
  let i = 0;
  while (i < 7) {
    const start = WEEKDAY_KEYS[i]!;
    const val = fmt(start);
    let j = i;
    while (j + 1 < 7 && fmt(WEEKDAY_KEYS[j + 1]!) === val) j++;
    const range = i === j ? label(start) : `${label(start)}–${label(WEEKDAY_KEYS[j]!)}`;
    parts.push(`${range} ${val}`);
    i = j + 1;
  }
  return parts.join('; ');
}
