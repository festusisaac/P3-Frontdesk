'use client';
import { useQuery } from '@tanstack/react-query';
import type { WeeklyHours } from '@p3/shared';
import { api } from './api';
import { addDays, isoDay } from './format';
import { WEEKDAYS } from './types';

/** What the public API says about a business. */
export interface PublicBusiness {
  name: string;
  slug: string;
  vertical: 'hotel' | 'salon' | 'clinic' | 'general_sme';
  timezone: string;
  address: string | null;
  city: string | null;
  logoUrl: string | null;
  hours: WeeklyHours;
  hoursSummary: string;
  waDisplayPhone: string | null;
  queueEnabled: boolean;
  cancellationPolicy: string | null;
  checkInTime?: string;
  checkOutTime?: string;
}
export interface PublicService {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  priceKobo: number;
  price: string;
  durationMinutes: number;
}
export interface PublicRoom {
  id: string;
  name: string;
  description: string | null;
  maxGuests: number;
  photos: string[];
  fromKobo: number;
  from: string;
}
export interface Slot {
  startsAt: string;
  endsAt: string;
  resourceId: string;
  resourceName: string;
  label: string;
  priceKobo: number;
}
export interface RoomOption {
  roomTypeId: string;
  name: string;
  maxGuests: number;
  roomsLeft: number;
  nights: number;
  nightly: unknown;
  totalKobo: number;
  available: boolean;
}
/** A booking as the customer sees it (GET /public/:slug/bookings/:ref). */
export interface PublicBooking {
  booking_ref: string;
  status: 'CONFIRMED' | 'CHECKED_IN' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW';
  what: string;
  when: string;
  starts_at: string | null;
  ends_at: string | null;
  check_in: string | null;
  check_out: string | null;
  units: number;
  guests: number | null;
  price_kobo: number;
  price: string;
  service_id: string | null;
  room_type_id: string | null;
  customer_name: string | null;
  cancellation_policy: string | null;
}
export interface TicketStatus {
  ticketId: string;
  ticketNo: string;
  status: 'WAITING' | 'CALLED' | 'SERVING' | 'DONE' | 'NO_SHOW' | 'CANCELLED';
  service: { id: string; name: string } | null;
  peopleAhead: number;
  wait: { minutes: number; low: number; high: number; text: string };
  joinedAt: string;
  calledAt: string | null;
}

/** Call the public API of one business. No login. */
export function pub<T>(slug: string, path: string, init: { method?: string; body?: unknown } = {}) {
  return api<T>(`/public/${encodeURIComponent(slug)}${path}`, { ...init, auth: false });
}

export const useBusiness = (slug: string) =>
  useQuery({ queryKey: ['public', slug], queryFn: () => pub<PublicBusiness>(slug, ''), staleTime: 60_000 });
export const usePublicServices = (slug: string, enabled = true) =>
  useQuery({ queryKey: ['public', slug, 'services'], queryFn: () => pub<PublicService[]>(slug, '/services'), staleTime: 60_000, enabled });
export const usePublicRooms = (slug: string, enabled = true) =>
  useQuery({ queryKey: ['public', slug, 'rooms'], queryFn: () => pub<PublicRoom[]>(slug, '/rooms'), staleTime: 60_000, enabled });

/** Day of the week ('mon'…'sun') for a YYYY-MM-DD date. */
export function weekdayOf(day: string) {
  return WEEKDAYS[(new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7]!;
}

/** The next n days the business is open, starting today in its time zone. */
export function openDays(hours: WeeklyHours, tz: string, n = 10, lookAhead = 30) {
  const today = isoDay(new Date(), tz);
  const out: string[] = [];
  for (let i = 0; i < lookAhead && out.length < n; i++) {
    const d = addDays(today, i);
    if ((hours[weekdayOf(d)] ?? []).length) out.push(d);
  }
  return out;
}

/** "Open now · until 19:00", "Opens 09:00", or "Closed today". */
export function openNow(hours: WeeklyHours, tz: string) {
  const now = new Date();
  const today = isoDay(now, tz);
  const hhmm = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
  const windows = hours[weekdayOf(today)] ?? [];
  const current = windows.find((w) => w.open <= hhmm && hhmm < w.close);
  if (current) return { open: true, text: `Open now · until ${current.close}` };
  const later = windows.find((w) => w.open > hhmm);
  return { open: false, text: later ? `Closed now · opens ${later.open}` : 'Closed for today' };
}

/** "1 h 30 min" */
export function minutes(min: number) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return [h ? `${h} h` : '', m ? `${m} min` : ''].filter(Boolean).join(' ') || '0 min';
}

/** A calendar file for the booking, so customers can add it to their phone's calendar. */
export function icsFile(b: PublicBooking, business: PublicBusiness) {
  const stamp = (iso: string) => iso.replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const esc = (s: string) => s.replace(/[\\,;]/g, (c) => `\\${c}`).replace(/\n/g, '\\n');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//P3 FrontDesk//EN', 'BEGIN:VEVENT', `UID:${b.booking_ref}@p3frontdesk`, `DTSTAMP:${stamp(new Date().toISOString())}`];
  if (b.starts_at) {
    lines.push(`DTSTART:${stamp(b.starts_at)}`, `DTEND:${stamp(b.ends_at ?? b.starts_at)}`);
  } else if (b.check_in && b.check_out) {
    lines.push(`DTSTART;VALUE=DATE:${b.check_in.replace(/-/g, '')}`, `DTEND;VALUE=DATE:${b.check_out.replace(/-/g, '')}`);
  }
  lines.push(`SUMMARY:${esc(`${b.what} · ${business.name}`)}`);
  if (business.address) lines.push(`LOCATION:${esc(business.address)}`);
  lines.push(`DESCRIPTION:${esc(`Reference ${b.booking_ref}`)}`, 'END:VEVENT', 'END:VCALENDAR');
  return new Blob([lines.join('\r\n')], { type: 'text/calendar' });
}
