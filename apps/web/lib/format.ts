import { formatNaira } from '@p3/shared';

/** ₦25,000 from kobo. */
export const naira = (kobo: number | null | undefined) => (kobo == null ? '—' : formatNaira(kobo));

const LOCALE = 'en-GB';

/** "Friday, 4 December" */
export function longDate(d: Date | string, timeZone?: string) {
  return new Date(d).toLocaleDateString(LOCALE, { weekday: 'long', day: 'numeric', month: 'long', timeZone });
}
/** "4 Dec 2026" */
export function shortDate(d: Date | string, timeZone?: string) {
  return new Date(d).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short', year: 'numeric', timeZone });
}
/** "Fri 4 Dec" */
export function dayLabel(d: Date | string, timeZone?: string) {
  return new Date(d).toLocaleDateString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short', timeZone });
}
/** "14:30" */
export function time(d: Date | string, timeZone?: string) {
  return new Date(d).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit', timeZone });
}
/** "4 min", "2 h", "3 d" */
export function ago(d: Date | string) {
  const s = Math.max(0, (Date.now() - new Date(d).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h`;
  return `${Math.floor(s / 86_400)} d`;
}
/** Today's date as YYYY-MM-DD in a time zone (Africa/Lagos by default). */
export function isoDay(d: Date = new Date(), timeZone = 'Africa/Lagos') {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
/** Add days to a YYYY-MM-DD string. */
export function addDays(day: string, n: number) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** "Good morning" / "Good afternoon" / "Good evening" */
export function greeting(d = new Date()) {
  const h = d.getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}
/** +2348031234567 → +234 803 123 4567 */
export function phone(p: string | null | undefined) {
  if (!p) return '';
  const m = p.match(/^\+234(\d{3})(\d{3})(\d{4})$/);
  return m ? `+234 ${m[1]} ${m[2]} ${m[3]}` : p;
}
/** "Adaeze Okafor" → "AO" */
export function initials(name: string | null | undefined) {
  if (!name) return '?';
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '')).toUpperCase();
}

export const VERTICAL_LABEL: Record<string, string> = {
  salon: 'Salon',
  hotel: 'Hotel',
  clinic: 'Clinic',
  general_sme: 'Business',
};
export const ROLE_LABEL: Record<string, string> = { owner: 'Owner', manager: 'Manager', staff: 'Staff' };

const HANDOFF: Record<string, string> = {
  'AI unavailable': 'The AI couldn’t reply, so the chat came to you',
  'staff took over': 'A team member took over',
  'staff replied': 'A team member replied',
  'owner replied from phone': 'You replied from your phone',
  'customer asked for a person': 'Asked to speak to a person',
  'monthly AI reply limit reached': 'This month’s AI replies are used up',
};
/** Why a chat is waiting for a person, in plain words. */
export function handoffLabel(reason: string | null | undefined) {
  if (!reason) return 'Waiting for a reply';
  return HANDOFF[reason] ?? reason.charAt(0).toUpperCase() + reason.slice(1);
}
/** Number of nights between two YYYY-MM-DD dates. */
export function nights(checkIn: string, checkOut: string) {
  return Math.round((new Date(checkOut.slice(0, 10)).getTime() - new Date(checkIn.slice(0, 10)).getTime()) / 86_400_000);
}

/** "0803 123 4567" or "234803…" → "+2348031234567". Other input is returned trimmed, for zod to check. */
export function toE164(input: string) {
  const d = input.replace(/[\s()-]/g, '');
  if (/^0\d{10}$/.test(d)) return `+234${d.slice(1)}`;
  if (/^234\d{10}$/.test(d)) return `+${d}`;
  return d;
}
/** Minutes after local midnight for an ISO time, in a time zone. */
export function minutesOfDay(iso: string, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso));
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  return h * 60 + m;
}

/** "2026-12-21" + "09:00" in a time zone → ISO with that zone's offset, e.g. "2026-12-21T09:00:00+01:00". */
export function zonedIso(day: string, hhmm: string, timeZone: string) {
  const guess = new Date(`${day}T${hhmm}:00Z`);
  const wall = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .format(guess)
    .replace(', ', 'T');
  const off = Math.round((new Date(`${wall}:00Z`).getTime() - guess.getTime()) / 60_000);
  const a = Math.abs(off);
  return `${day}T${hhmm}:00${off < 0 ? '-' : '+'}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
}

/** "21 – 27 Dec", or "26 Dec" for a single day, in a time zone. */
export function dayRange(from: string, to: string, timeZone?: string) {
  const f = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone });
  const a = f.format(new Date(from));
  const b = f.format(new Date(to));
  return a === b ? a : `${a} – ${b}`;
}
