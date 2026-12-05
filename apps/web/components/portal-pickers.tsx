'use client';
import { useQuery } from '@tanstack/react-query';
import { CalendarX } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { addDays, isoDay, naira } from '@/lib/format';
import { openDays, pub, type PublicBusiness, type RoomOption, type Slot } from '@/lib/portal';
import { cn } from '@/lib/utils';
import { Field, Input, Select } from './ui/field';
import { Empty, Loading } from './ui/states';
import { errorMessage } from '@/lib/api';

export interface SlotChoice {
  slot: Slot;
  /** null when the customer chose "Anyone free" */
  staffId: string | null;
  day: string;
}

const dayParts = (d: string, tz: string) => {
  const date = new Date(`${d}T12:00:00Z`);
  const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { ...o, timeZone: 'UTC' }).format(date);
  return { wd: f({ weekday: 'short' }), n: f({ day: 'numeric' }), long: f({ weekday: 'long', day: 'numeric', month: 'short' }), tz };
};
export const longDay = (d: string) => dayParts(d, 'UTC').long;

/** Day chips, a stylist choice and the free times for one service. */
export function SlotChooser({ slug, biz, serviceId, onChange }: { slug: string; biz: PublicBusiness; serviceId: string; onChange: (c: SlotChoice | null) => void }) {
  const days = useMemo(() => openDays(biz.hours, biz.timezone, 10), [biz]);
  const [day, setDay] = useState(days[0] ?? isoDay(new Date(), biz.timezone));
  const [staffId, setStaffId] = useState('');
  const [picked, setPicked] = useState<Slot | null>(null);
  const staff = useQuery({
    queryKey: ['public', slug, 'staff', serviceId],
    queryFn: () => pub<{ id: string; name: string }[]>(slug, `/staff?serviceId=${serviceId}`),
    enabled: !!serviceId,
  });
  const slots = useQuery({
    queryKey: ['public', slug, 'slots', serviceId, day, staffId],
    queryFn: () => pub<{ slots: Slot[] }>(slug, `/availability?serviceId=${serviceId}&date=${day}${staffId ? `&staffId=${staffId}` : ''}`),
    enabled: !!serviceId,
  });
  // One button per time; with "Anyone free" the first free person takes it.
  const times = useMemo(() => {
    const seen = new Set<string>();
    return (slots.data?.slots ?? []).filter((s) => !seen.has(s.startsAt) && seen.add(s.startsAt));
  }, [slots.data]);

  useEffect(() => {
    setPicked(null);
    onChange(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serviceId, day, staffId]);

  const pick = (s: Slot) => {
    setPicked(s);
    onChange({ slot: s, staffId: staffId || null, day });
  };

  return (
    <div className="flex flex-col gap-5">
      <fieldset className="min-w-0">
        <legend className="mb-2 text-sm font-semibold">Day</legend>
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1">
          {days.map((d) => {
            const p = dayParts(d, biz.timezone);
            const on = d === day;
            return (
              <button
                key={d}
                type="button"
                aria-pressed={on}
                aria-label={p.long}
                onClick={() => setDay(d)}
                className={cn(
                  'flex min-h-16 min-w-14 shrink-0 flex-col items-center justify-center gap-0.5 rounded-[10px] border px-2',
                  on ? 'border-ink bg-ink text-white' : 'border-field bg-card text-ink hover:border-ink',
                )}
              >
                <span className="text-sm">{p.wd}</span>
                <span className="text-base font-bold">{p.n}</span>
              </button>
            );
          })}
        </div>
      </fieldset>
      {(staff.data?.length ?? 0) > 1 && (
        <Field label="Stylist">
          {(a) => (
            <Select {...a} value={staffId} onChange={(e) => setStaffId(e.target.value)}>
              <option value="">Anyone free</option>
              {staff.data!.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
      )}
      <fieldset className="min-w-0">
        <legend className="mb-2 text-sm font-semibold">Free times on {longDay(day)}</legend>
        {slots.isPending ? (
          <Loading label="Finding free times…" className="py-3" />
        ) : slots.isError ? (
          <p className="text-base text-danger">{errorMessage(slots.error)}</p>
        ) : !times.length ? (
          <Empty icon={CalendarX} title="No free times on this day" className="py-3">
            Try another day{staffId ? ', or choose Anyone free' : ''}.
          </Empty>
        ) : (
          <div className="grid grid-cols-3 gap-2">
            {times.map((s) => {
              const on = picked?.startsAt === s.startsAt;
              return (
                <button
                  key={s.startsAt}
                  type="button"
                  aria-pressed={on}
                  onClick={() => pick(s)}
                  className={cn('min-h-12 rounded-[var(--radius-control)] text-base font-semibold', on ? 'border-2 border-deep bg-leaf text-deep' : 'border border-field bg-card hover:border-ink')}
                >
                  {s.label}
                </button>
              );
            })}
          </div>
        )}
      </fieldset>
    </div>
  );
}

export interface StayChoice {
  room: RoomOption;
  checkIn: string;
  checkOut: string;
  guests: number;
}

/** Check-in and check-out dates, guests, and the room types free for those nights. */
export function StayChooser({ slug, biz, roomId, onChange }: { slug: string; biz: PublicBusiness; roomId?: string; onChange: (c: StayChoice | null) => void }) {
  const today = isoDay(new Date(), biz.timezone);
  const [checkIn, setCheckIn] = useState(today);
  const [checkOut, setCheckOut] = useState(addDays(today, 1));
  const [guests, setGuests] = useState(1);
  const [picked, setPicked] = useState<string | undefined>(roomId);
  const valid = !!checkIn && !!checkOut && checkOut > checkIn;
  const rooms = useQuery({
    queryKey: ['public', slug, 'rooms-free', checkIn, checkOut, guests],
    queryFn: () => pub<RoomOption[]>(slug, `/availability?checkIn=${checkIn}&checkOut=${checkOut}&guests=${guests}`),
    enabled: valid,
  });

  useEffect(() => {
    const r = rooms.data?.find((x) => x.roomTypeId === picked && x.available);
    onChange(r && valid ? { room: r, checkIn, checkOut, guests } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rooms.data, picked, valid]);

  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Check in">
          {(a) => (
            <Input
              {...a}
              type="date"
              min={today}
              value={checkIn}
              onChange={(e) => {
                setCheckIn(e.target.value);
                if (e.target.value >= checkOut) setCheckOut(addDays(e.target.value, 1));
              }}
            />
          )}
        </Field>
        <Field label="Check out" error={valid ? undefined : 'Check-out must be after check-in'}>
          {(a) => <Input {...a} type="date" min={addDays(checkIn || today, 1)} value={checkOut} onChange={(e) => setCheckOut(e.target.value)} />}
        </Field>
      </div>
      <Field label="Guests">
        {(a) => (
          <Select {...a} value={guests} onChange={(e) => setGuests(Number(e.target.value))}>
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {valid && (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-semibold">Room</legend>
          {rooms.isPending ? (
            <Loading label="Checking rooms…" className="py-3" />
          ) : rooms.isError ? (
            <p className="text-base text-danger">{errorMessage(rooms.error)}</p>
          ) : !rooms.data.some((r) => r.available) ? (
            <Empty icon={CalendarX} title="Nothing free for those nights" className="py-3">
              Try other dates.
            </Empty>
          ) : (
            rooms.data.map((r) => (
              <label
                key={r.roomTypeId}
                className={cn(
                  'flex min-h-14 cursor-pointer items-center justify-between gap-3 rounded-[var(--radius-control)] border bg-card px-3.5 py-2.5',
                  picked === r.roomTypeId ? 'border-2 border-deep bg-leaf' : 'border-field',
                  !r.available && 'cursor-not-allowed opacity-60',
                )}
              >
                <span className="flex items-center gap-3">
                  <input type="radio" name="room" className="size-5 accent-[#2F4A05]" disabled={!r.available} checked={picked === r.roomTypeId} onChange={() => setPicked(r.roomTypeId)} />
                  <span className="flex flex-col">
                    <span className="font-semibold">{r.name}</span>
                    <span className="text-sm text-ink-soft">{r.available ? `Up to ${r.maxGuests} guests · ${r.roomsLeft} left` : 'Full for these nights'}</span>
                  </span>
                </span>
                {r.available && (
                  <span className="text-right text-sm whitespace-nowrap">
                    <span className="block text-base font-semibold">{naira(r.totalKobo)}</span>
                    {r.nights} {r.nights === 1 ? 'night' : 'nights'}
                  </span>
                )}
              </label>
            ))
          )}
        </fieldset>
      )}
    </div>
  );
}
