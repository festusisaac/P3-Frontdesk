'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useMemo, useState } from 'react';
import { NewBookingDialog, RescheduleDialog } from '@/components/booking-dialogs';
import { Slant } from '@/components/brand';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { BookingChip } from '@/components/ui/chip';
import { Field, FormError, Textarea } from '@/components/ui/field';
import { Empty, ErrorState, Loading } from '@/components/ui/states';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { addDays, dayLabel, isoDay, longDate, minutesOfDay, naira, nights, phone, shortDate, time } from '@/lib/format';
import { useResources, useTenant } from '@/lib/queries';
import type { Booking, BookingStatus } from '@/lib/types';
import { WEEKDAYS } from '@/lib/types';
import { cn } from '@/lib/utils';

const HOUR = 64; // px per hour
const SOURCE: Record<string, string> = { whatsapp: 'WhatsApp (AI)', web: 'Booking page', staff: 'Staff' };

const BLOCK: Record<BookingStatus, string> = {
  COMPLETED: 'border-[#DADCD2] bg-stone text-stone-ink',
  CHECKED_IN: 'border-ink bg-ink text-white',
  CONFIRMED: 'border-[#B9CF8F] bg-leaf text-deep',
  NO_SHOW: 'border-[#E9C3B9] bg-danger-tint text-danger',
  CANCELLED: 'border-line bg-card text-ink-soft line-through',
};
const STATUS_WORD: Record<BookingStatus, string> = {
  COMPLETED: 'Completed',
  CHECKED_IN: 'Checked in',
  CONFIRMED: '',
  NO_SHOW: 'No-show',
  CANCELLED: 'Cancelled',
};

// ───────────── Booking detail panel ─────────────
function BookingPanel({ booking, tz, noShowAfterMin, onReschedule }: { booking: Booking | null; tz: string; noShowAfterMin: number; onReschedule: () => void }) {
  const qc = useQueryClient();
  const [cancelling, setCancelling] = useState(false);
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState<string | null>(null);
  const update = useMutation({
    mutationFn: (body: Record<string, unknown>) => api<{ booking: Booking }>(`/admin/bookings/${booking!.id}`, { method: 'PATCH', body }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['bookings'] });
      setCancelling(false);
      setNotes(null);
    },
  });

  if (!booking)
    return (
      <Card className="flex-[1_1_280px]">
        <Empty icon={CalendarDays} title="Pick a booking" className="py-2">
          Choose a booking on the calendar to see its details and check the customer in.
        </Empty>
      </Card>
    );

  const b = booking;
  const stay = !!b.checkInDate;
  const noShowFrom = b.startsAt ? new Date(new Date(b.startsAt).getTime() + noShowAfterMin * 60_000) : null;
  const canNoShow = b.status === 'CONFIRMED' && (!noShowFrom || noShowFrom <= new Date());
  const err = update.error instanceof ApiError && update.error.code === 'TOO_EARLY' ? `You can mark a no-show from ${time(noShowFrom!.toISOString(), tz)}.` : update.error ? errorMessage(update.error) : null;

  return (
    <aside aria-label="Selected booking" className="flex flex-[1_1_280px] flex-col gap-4 rounded-[var(--radius-card)] border border-line bg-card p-6">
      <div className="flex items-center gap-2.5">
        <Slant className="h-2 w-6" />
        <span className="text-sm font-bold tracking-[0.08em] text-deep uppercase">Booking {b.refCode}</span>
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-base font-bold">{b.customer.name ?? 'Name not given'}</span>
        <a href={`tel:${b.customer.phoneE164}`} className="text-base text-stone-ink">
          {phone(b.customer.phoneE164)}
        </a>
      </div>
      <dl className="grid grid-cols-[96px_1fr] gap-x-3 gap-y-2.5 text-base">
        <dt className="text-ink-soft">{stay ? 'Room' : 'Service'}</dt>
        <dd className="font-semibold">{stay ? b.resource.name : (b.service?.name ?? '—')}</dd>
        <dt className="text-ink-soft">{stay ? 'Dates' : 'Time'}</dt>
        <dd className="font-semibold">
          {stay
            ? `${shortDate(b.checkInDate!, 'UTC')} to ${shortDate(b.checkOutDate!, 'UTC')} · ${nights(b.checkInDate!, b.checkOutDate!)} nights`
            : `${dayLabel(b.startsAt!, tz)}, ${time(b.startsAt!, tz)}–${time(b.endsAt!, tz)}`}
        </dd>
        {!stay && (
          <>
            <dt className="text-ink-soft">With</dt>
            <dd className="font-semibold">{b.resource.name}</dd>
          </>
        )}
        {stay && (
          <>
            <dt className="text-ink-soft">Guests</dt>
            <dd className="font-semibold">
              {b.guests ?? 1} · {b.units} room{b.units === 1 ? '' : 's'}
            </dd>
          </>
        )}
        <dt className="text-ink-soft">Price</dt>
        <dd className="font-semibold">{naira(b.totalKobo)}</dd>
        <dt className="text-ink-soft">Booked via</dt>
        <dd className="font-semibold">{SOURCE[b.source] ?? b.source}</dd>
        <dt className="text-ink-soft">Status</dt>
        <dd>
          <BookingChip status={b.status} />
        </dd>
      </dl>
      <FormError>{err}</FormError>

      {b.status === 'CONFIRMED' && (
        <Button onClick={() => update.mutate({ status: 'CHECKED_IN' })} disabled={update.isPending}>
          {stay ? 'Check guest in' : 'Check in'}
        </Button>
      )}
      {b.status === 'CHECKED_IN' && (
        <Button onClick={() => update.mutate({ status: 'COMPLETED' })} disabled={update.isPending}>
          {stay ? 'Check guest out' : 'Mark as done'}
        </Button>
      )}
      {(b.status === 'CONFIRMED' || b.status === 'CHECKED_IN') && !cancelling && (
        <div className="grid grid-cols-2 gap-2.5">
          <Button variant="outline" onClick={onReschedule}>
            Reschedule
          </Button>
          <Button variant="outline" onClick={() => setCancelling(true)}>
            Cancel
          </Button>
        </div>
      )}
      {cancelling && (
        <div className="flex flex-col gap-3 rounded-[var(--radius-control)] border border-line p-3">
          <Field label="Reason (optional)" hint="The customer is told their booking is cancelled.">
            {(a) => <Textarea {...a} rows={2} className="min-h-16" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />}
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setCancelling(false)}>
              Keep booking
            </Button>
            <Button variant="outline" onClick={() => update.mutate({ status: 'CANCELLED', reason: reason || undefined })} disabled={update.isPending}>
              Cancel booking
            </Button>
          </div>
        </div>
      )}
      {b.status === 'CONFIRMED' && !stay && (
        <>
          <Button variant="destructive-outline" onClick={() => update.mutate({ status: 'NO_SHOW' })} disabled={!canNoShow || update.isPending}>
            Mark as no-show
          </Button>
          {noShowFrom && !canNoShow && (
            <span className="text-sm text-ink-soft">
              No-show can be marked from {time(noShowFrom.toISOString(), tz)}, {noShowAfterMin} minutes after the start time.
            </span>
          )}
        </>
      )}

      <div className="flex flex-col gap-2 border-t border-line-soft pt-4">
        {notes === null ? (
          <>
            <span className="text-sm font-semibold">Notes</span>
            <span className="text-base whitespace-pre-wrap text-stone-ink">{b.notes || 'No notes.'}</span>
            <Button variant="link" className="self-start" onClick={() => setNotes(b.notes ?? '')}>
              Edit notes
            </Button>
          </>
        ) : (
          <>
            <Field label="Notes">{(a) => <Textarea {...a} rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />}</Field>
            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => setNotes(null)}>
                Cancel
              </Button>
              <Button onClick={() => update.mutate({ notes: notes || null })} disabled={update.isPending}>
                Save notes
              </Button>
            </div>
          </>
        )}
      </div>
    </aside>
  );
}

// ───────────── Day grid by staff ─────────────
function DayGrid({
  date,
  tz,
  bookings,
  selected,
  onSelect,
  hours,
}: {
  date: string;
  tz: string;
  bookings: Booking[];
  selected?: string;
  onSelect: (b: Booking) => void;
  hours: { open: string; close: string }[];
}) {
  const resources = useResources();
  const columns = useMemo(() => {
    const cols = (resources.data ?? []).filter((r) => r.type !== 'room_category' && r.isActive).map((r) => ({ id: r.id, name: r.name }));
    for (const b of bookings) if (!cols.some((c) => c.id === b.resourceId)) cols.push({ id: b.resourceId, name: b.resource.name });
    return cols;
  }, [resources.data, bookings]);

  // Visible hours: opening hours for that day, stretched to fit any booking outside them
  const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
  let start = hours.length ? Math.min(...hours.map((w) => toMin(w.open))) : 8 * 60;
  let end = hours.length ? Math.max(...hours.map((w) => toMin(w.close))) : 20 * 60;
  for (const b of bookings) {
    start = Math.min(start, minutesOfDay(b.startsAt!, tz));
    end = Math.max(end, minutesOfDay(b.endsAt!, tz) || 24 * 60);
  }
  const first = Math.floor(start / 60);
  const last = Math.ceil(end / 60);
  const height = (last - first) * HOUR;
  const nowMin = isoDay(new Date(), tz) === date ? minutesOfDay(new Date().toISOString(), tz) : null;

  if (resources.isLoading) return <Loading />;
  if (!columns.length)
    return (
      <Empty icon={CalendarDays} title="No staff set up yet" className="px-6">
        Add your team under Staff and hours to see their day here.
      </Empty>
    );
  const grid = { gridTemplateColumns: `64px repeat(${columns.length}, minmax(180px, 1fr))` };
  return (
    <div className="min-w-0 overflow-x-auto">
      <div className="grid border-b border-line" style={grid}>
        <span />
        {columns.map((c) => {
          const n = bookings.filter((b) => b.resourceId === c.id && b.status !== 'CANCELLED').length;
          return (
            <div key={c.id} className="flex flex-col gap-0.5 border-l border-line-soft px-4 py-3.5">
              <span className="text-base font-bold">{c.name}</span>
              <span className="text-sm text-ink-soft">
                {n} booking{n === 1 ? '' : 's'}
              </span>
            </div>
          );
        })}
      </div>
      <div className="relative grid" style={grid}>
        <div className="relative" style={{ height }}>
          {Array.from({ length: last - first }, (_, i) => (
            <span key={i} className="absolute right-2.5 text-sm text-ink-soft" style={{ top: i * HOUR + 4 }}>
              {String(first + i).padStart(2, '0')}:00
            </span>
          ))}
        </div>
        {columns.map((c) => (
          <div
            key={c.id}
            className="relative border-l border-line-soft"
            style={{ height, backgroundImage: `repeating-linear-gradient(to bottom, #EEEFE8 0, #EEEFE8 1px, transparent 1px, transparent ${HOUR}px)` }}
          >
            {bookings
              .filter((b) => b.resourceId === c.id && b.status !== 'CANCELLED')
              .map((b) => {
                const top = ((minutesOfDay(b.startsAt!, tz) - first * 60) / 60) * HOUR;
                const endMin = minutesOfDay(b.endsAt!, tz) || 24 * 60;
                const h = Math.max(44, ((endMin - minutesOfDay(b.startsAt!, tz)) / 60) * HOUR - 4);
                const on = b.id === selected;
                return (
                  <button
                    key={b.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => onSelect(b)}
                    className={cn(
                      'absolute right-1.5 left-1.5 flex flex-col gap-0.5 overflow-hidden rounded-lg border px-2.5 py-2 text-left',
                      on ? 'border-2 border-green bg-deep text-white' : BLOCK[b.status],
                    )}
                    style={{ top: top + 2, height: h }}
                  >
                    <span className="truncate text-sm font-bold">{b.customer.name ?? phone(b.customer.phoneE164)}</span>
                    <span className="truncate text-sm">
                      {b.service?.name ?? 'Booking'} · {STATUS_WORD[b.status] || time(b.startsAt!, tz)}
                    </span>
                  </button>
                );
              })}
          </div>
        ))}
        {nowMin !== null && nowMin >= first * 60 && nowMin <= last * 60 && (
          <div aria-hidden className="pointer-events-none absolute right-0 left-16 border-t-2 border-danger" style={{ top: ((nowMin - first * 60) / 60) * HOUR }} />
        )}
      </div>
    </div>
  );
}

// ───────────── Week and hotel lists ─────────────
function BookingList({ groups, tz, selected, onSelect }: { groups: { label: string; items: Booking[] }[]; tz: string; selected?: string; onSelect: (b: Booking) => void }) {
  if (!groups.some((g) => g.items.length)) return <Empty icon={CalendarDays} title="No bookings" className="px-6" />;
  return (
    <div className="flex flex-col">
      {groups.map((g) => (
        <section key={g.label} className="border-b border-line-soft px-5 py-4 last:border-b-0">
          <h2 className="mb-2 text-sm font-bold tracking-[0.06em] text-deep uppercase">{g.label}</h2>
          {g.items.length ? (
            <ul className="flex flex-col">
              {g.items.map((b) => (
                <li key={b.id}>
                  <button
                    type="button"
                    aria-pressed={b.id === selected}
                    onClick={() => onSelect(b)}
                    className={cn(
                      'grid min-h-11 w-full grid-cols-[72px_minmax(0,1fr)_auto] items-center gap-3 rounded-md px-2 py-2 text-left',
                      b.id === selected ? 'bg-leaf' : 'hover:bg-page',
                    )}
                  >
                    <span className="text-base font-semibold">{b.startsAt ? time(b.startsAt, tz) : `${nights(b.checkInDate!, b.checkOutDate!)} nt`}</span>
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-base font-semibold">{b.customer.name ?? phone(b.customer.phoneE164)}</span>
                      <span className="truncate text-sm text-ink-soft">
                        {b.startsAt ? `${b.service?.name ?? ''} · ${b.resource.name}` : `${b.resource.name} · ${shortDate(b.checkInDate!, 'UTC')} to ${shortDate(b.checkOutDate!, 'UTC')}`}
                      </span>
                    </span>
                    <BookingChip status={b.status} />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-ink-soft">Nothing booked.</p>
          )}
        </section>
      ))}
    </div>
  );
}

function CalendarView() {
  const router = useRouter();
  const params = useSearchParams();
  const { session } = useAuth();
  const tenant = useTenant();
  const tz = tenant.data?.timezone ?? 'Africa/Lagos';
  const hotel = session?.tenant?.vertical === 'hotel';
  const today = isoDay(new Date(), tz);
  const date = params.get('date') ?? today;
  const view = (params.get('view') as 'day' | 'week') ?? 'day';
  const [selectedId, setSelectedId] = useState<string | undefined>(params.get('b') ?? undefined);
  const [moving, setMoving] = useState<Booking | null>(null);
  const showNew = params.get('new') === '1';

  const setParams = (p: Record<string, string | null>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(p)) {
      if (v === null) next.delete(k);
      else next.set(k, v);
    }
    router.replace(`/dashboard/calendar?${next.toString()}`);
  };

  const span = view === 'week' || hotel ? 7 : 1;
  const from = date;
  const to = addDays(from, span - 1);
  const q = useQuery({
    queryKey: ['bookings', 'calendar', from, to],
    queryFn: () => api<Booking[]>(`/admin/bookings?from=${from}&to=${to}`),
  });
  const bookings = q.data ?? [];
  const selected = bookings.find((b) => b.id === selectedId) ?? null;
  const weekday = WEEKDAYS[(new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7]!;
  const dayHours = tenant.data?.settings?.businessHours?.[weekday] ?? [];
  const dayBookings = bookings.filter((b) => b.startsAt && isoDay(new Date(b.startsAt), tz) === date);

  const groups = hotel
    ? [
        { label: 'Arriving', items: bookings.filter((b) => b.checkInDate?.slice(0, 10) === date && b.status !== 'CANCELLED') },
        { label: 'Staying', items: bookings.filter((b) => b.checkInDate && b.checkInDate.slice(0, 10) < date && b.checkOutDate!.slice(0, 10) > date && b.status !== 'CANCELLED') },
        { label: 'Leaving', items: bookings.filter((b) => b.checkOutDate?.slice(0, 10) === date && b.status !== 'CANCELLED') },
        { label: 'Later this week', items: bookings.filter((b) => b.checkInDate && b.checkInDate.slice(0, 10) > date && b.status !== 'CANCELLED') },
      ]
    : Array.from({ length: 7 }, (_, i) => {
        const d = addDays(from, i);
        return { label: d === today ? `Today · ${dayLabel(`${d}T12:00:00Z`, 'UTC')}` : dayLabel(`${d}T12:00:00Z`, 'UTC'), items: bookings.filter((b) => b.startsAt && isoDay(new Date(b.startsAt), tz) === d) };
      });

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-4">
          <h1 className="font-heading text-display font-bold uppercase">Calendar</h1>
          <div className="flex items-center gap-1">
            <Button variant="secondary" size="icon" aria-label={view === 'week' ? 'Previous week' : 'Previous day'} onClick={() => setParams({ date: addDays(date, view === 'week' ? -7 : -1) })}>
              <ChevronLeft strokeWidth={2} aria-hidden />
            </Button>
            <span className="min-w-44 px-3 text-center text-base font-semibold" aria-live="polite">
              {view === 'week' ? `${dayLabel(`${from}T12:00:00Z`, 'UTC')} – ${dayLabel(`${to}T12:00:00Z`, 'UTC')}` : longDate(`${date}T12:00:00Z`, 'UTC')}
            </span>
            <Button variant="secondary" size="icon" aria-label={view === 'week' ? 'Next week' : 'Next day'} onClick={() => setParams({ date: addDays(date, view === 'week' ? 7 : 1) })}>
              <ChevronRight strokeWidth={2} aria-hidden />
            </Button>
            {date !== today && (
              <Button variant="link" className="ml-2" onClick={() => setParams({ date: null })}>
                Today
              </Button>
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-3">
          {!hotel && (
            <div role="group" aria-label="View" className="flex rounded-[var(--radius-control)] border border-field bg-card p-[3px]">
              {(['day', 'week'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={view === v}
                  onClick={() => setParams({ view: v === 'day' ? null : v })}
                  className={cn('min-h-[38px] rounded-md px-4 text-base capitalize', view === v ? 'bg-ink font-semibold text-white' : 'font-medium')}
                >
                  {v}
                </button>
              ))}
            </div>
          )}
          <Button onClick={() => setParams({ new: '1' })}>New booking</Button>
        </div>
      </header>

      <div className="flex flex-wrap items-start gap-6">
        <section aria-label={view === 'week' ? 'Week' : 'Day schedule'} className="min-w-0 flex-[3_1_600px] overflow-hidden rounded-[var(--radius-card)] border border-line bg-card">
          {q.isLoading || tenant.isLoading ? (
            <Loading className="px-6" />
          ) : q.error ? (
            <ErrorState error={q.error} retry={() => q.refetch()} className="px-6" />
          ) : hotel || view === 'week' ? (
            <BookingList groups={groups} tz={tz} selected={selectedId} onSelect={(b) => setSelectedId(b.id)} />
          ) : (
            <DayGrid date={date} tz={tz} bookings={dayBookings} selected={selectedId} onSelect={(b) => setSelectedId(b.id)} hours={dayHours} />
          )}
        </section>
        <BookingPanel key={selected?.id ?? 'none'} booking={selected} tz={tz} noShowAfterMin={tenant.data?.settings?.noShowAfterMin ?? 30} onReschedule={() => setMoving(selected)} />
      </div>

      {showNew && (
        <NewBookingDialog
          open
          hotel={hotel}
          tz={tz}
          initial={{ phone: params.get('phone') ?? undefined, name: params.get('name') ?? undefined, date }}
          onClose={() => setParams({ new: null, phone: null, name: null })}
          onBooked={(b) => {
            setSelectedId(b.id);
            setParams({ new: null, phone: null, name: null, date: b.startsAt ? isoDay(new Date(b.startsAt), tz) : (b.checkInDate?.slice(0, 10) ?? date) });
          }}
        />
      )}
      {moving && (
        <RescheduleDialog
          booking={moving}
          tz={tz}
          onClose={() => setMoving(null)}
          onMoved={(b) => {
            setSelectedId(b.id);
            setParams({ date: b.startsAt ? isoDay(new Date(b.startsAt), tz) : (b.checkInDate?.slice(0, 10) ?? date) });
          }}
        />
      )}
    </div>
  );
}

export default function CalendarPage() {
  return (
    <Suspense fallback={<Loading />}>
      <CalendarView />
    </Suspense>
  );
}
