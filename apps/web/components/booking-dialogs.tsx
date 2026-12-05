'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarX } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { adminCreateBookingSchema, type BookingTarget } from '@p3/shared';
import { Button } from './ui/button';
import { Dialog, DialogActions } from './ui/dialog';
import { Field, FormError, Input, Select, Textarea } from './ui/field';
import { Empty, Loading } from './ui/states';
import { api, ApiError, errorMessage } from '@/lib/api';
import { addDays, isoDay, naira, time, toE164 } from '@/lib/format';
import { useResources, useServices } from '@/lib/queries';
import type { Booking } from '@/lib/types';
import { formResolver } from '@/lib/zod-messages';
import { cn } from '@/lib/utils';

interface Slot {
  startsAt: string;
  endsAt: string;
  resourceId: string;
  resourceName: string;
  priceKobo: number;
}
interface RoomOption {
  roomTypeId: string;
  name: string;
  maxGuests: number;
  roomsLeft: number;
  nights: number;
  totalKobo: number;
  available: boolean;
}

function bookingError(e: unknown) {
  if (e instanceof ApiError) {
    if (e.code === 'SLOT_TAKEN') return 'Someone has just taken that time. Pick another one.';
    if (e.code === 'NO_ROOMS_LEFT') return 'That room type has just sold out for those nights.';
  }
  return errorMessage(e);
}

/** Free times for a service on a day, grouped by time; picking one also picks a staff member. */
function SlotPicker({
  serviceId,
  staffId,
  date,
  tz,
  value,
  onChange,
}: {
  serviceId: string;
  staffId: string;
  date: string;
  tz: string;
  value: Slot | null;
  onChange: (s: Slot) => void;
}) {
  const q = useQuery({
    queryKey: ['availability', serviceId, date, staffId],
    queryFn: () => api<{ slots: Slot[] }>(`/admin/availability?serviceId=${serviceId}&date=${date}${staffId ? `&staffId=${staffId}` : ''}`),
    enabled: !!serviceId && !!date,
  });
  // One button per time: the first free staff member at that time
  const slots = useMemo(() => {
    const seen = new Set<string>();
    return (q.data?.slots ?? []).filter((s) => !seen.has(s.startsAt) && seen.add(s.startsAt));
  }, [q.data]);
  if (!serviceId) return <p className="text-base text-ink-soft">Choose a service to see free times.</p>;
  if (q.isLoading) return <Loading label="Finding free times…" className="py-3" />;
  if (q.error) return <p className="text-base text-danger">{errorMessage(q.error)}</p>;
  if (!slots.length)
    return (
      <Empty icon={CalendarX} title="No free times on this day" className="py-3">
        Try another day{staffId ? ' or any staff member' : ''}.
      </Empty>
    );
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-semibold">Free times</legend>
      <div className="grid max-h-56 grid-cols-[repeat(auto-fill,minmax(88px,1fr))] gap-2 overflow-y-auto">
        {slots.map((s) => {
          const on = value?.startsAt === s.startsAt;
          return (
            <button
              key={s.startsAt}
              type="button"
              aria-pressed={on}
              onClick={() => onChange(s)}
              className={cn(
                'flex min-h-11 flex-col items-center justify-center rounded-[var(--radius-control)] border px-2 text-base font-semibold',
                on ? 'border-deep bg-deep text-white' : 'border-field bg-card hover:bg-page',
              )}
            >
              {time(s.startsAt, tz)}
              {!staffId && <span className={cn('text-sm font-normal', on ? 'text-leaf' : 'text-ink-soft')}>{s.resourceName}</span>}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

function StayPicker({
  roomTypeId,
  checkIn,
  checkOut,
  guests,
  onPick,
}: {
  roomTypeId: string;
  checkIn: string;
  checkOut: string;
  guests: number;
  onPick: (r: RoomOption | null) => void;
}) {
  const valid = checkIn && checkOut && checkOut > checkIn;
  const q = useQuery({
    queryKey: ['availability', 'rooms', checkIn, checkOut, guests],
    queryFn: () => api<RoomOption[]>(`/admin/availability?checkIn=${checkIn}&checkOut=${checkOut}&guests=${guests}`),
    enabled: !!valid,
  });
  if (!valid) return <p className="text-base text-ink-soft">Choose check-in and check-out dates.</p>;
  if (q.isLoading) return <Loading label="Checking rooms…" className="py-3" />;
  if (q.error) return <p className="text-base text-danger">{errorMessage(q.error)}</p>;
  const options = q.data ?? [];
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-2 text-sm font-semibold">Room type</legend>
      {options.map((r) => (
        <label
          key={r.roomTypeId}
          className={cn(
            'flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-[var(--radius-control)] border px-3.5 py-2',
            roomTypeId === r.roomTypeId ? 'border-deep bg-leaf' : 'border-field',
            !r.available && 'cursor-not-allowed opacity-60',
          )}
        >
          <span className="flex items-center gap-3">
            <input type="radio" name="room" className="size-5 accent-[#2F4A05]" disabled={!r.available} checked={roomTypeId === r.roomTypeId} onChange={() => onPick(r)} />
            <span className="flex flex-col">
              <span className="text-base font-semibold">{r.name}</span>
              <span className="text-sm text-ink-soft">{r.available ? `${r.roomsLeft} left · up to ${r.maxGuests} guests` : 'Sold out for these nights'}</span>
            </span>
          </span>
          <span className="text-base font-semibold">{naira(r.totalKobo)}</span>
        </label>
      ))}
    </fieldset>
  );
}

const customerForm = z.object({
  phone: adminCreateBookingSchema.shape.customer.shape.phone,
  name: z.string().trim().max(120).optional(),
  notes: z.string().max(1000).optional(),
});

/** Staff booking for a phone or walk-in customer. */
export function NewBookingDialog({
  open,
  onClose,
  hotel,
  tz,
  initial,
  onBooked,
}: {
  open: boolean;
  onClose: () => void;
  hotel: boolean;
  tz: string;
  initial?: { phone?: string; name?: string; date?: string };
  onBooked?: (b: Booking) => void;
}) {
  const qc = useQueryClient();
  const services = useServices();
  const resources = useResources();
  const staff = (resources.data ?? []).filter((r) => r.type !== 'room_category' && r.isActive);
  const today = isoDay(new Date(), tz);
  const [serviceId, setServiceId] = useState('');
  const [staffId, setStaffId] = useState('');
  const [date, setDate] = useState(initial?.date ?? today);
  const [slot, setSlot] = useState<Slot | null>(null);
  const [checkIn, setCheckIn] = useState(today);
  const [checkOut, setCheckOut] = useState(addDays(today, 1));
  const [guests, setGuests] = useState(1);
  const [room, setRoom] = useState<RoomOption | null>(null);
  const [error, setError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof customerForm>>({
    resolver: formResolver(customerForm),
    defaultValues: { phone: initial?.phone ?? '', name: initial?.name ?? '' },
  });
  const staffForService = serviceId ? staff.filter((s) => s.resourceServices.some((x) => x.serviceId === serviceId)) : staff;

  const submit = handleSubmit(async (v) => {
    setError(null);
    let target: BookingTarget;
    if (hotel) {
      if (!room) return setError('Choose a room type.');
      target = { kind: 'stay', roomTypeId: room.roomTypeId, checkIn, checkOut, guests, units: 1 };
    } else {
      if (!slot) return setError('Choose a free time.');
      target = { kind: 'slot', serviceId, startsAt: slot.startsAt, resourceId: slot.resourceId };
    }
    try {
      const r = await api<{ booking: Booking }>('/admin/bookings', {
        method: 'POST',
        body: adminCreateBookingSchema.parse({ customer: { phone: v.phone, name: v.name || undefined }, target, notes: v.notes || undefined }),
      });
      await qc.invalidateQueries({ queryKey: ['bookings'] });
      await qc.invalidateQueries({ queryKey: ['availability'] });
      // onBooked closes the dialog itself (one navigation, so nothing overwrites it)
      if (onBooked) onBooked(r.booking);
      else onClose();
    } catch (e) {
      setError(bookingError(e));
    }
  });

  return (
    <Dialog open={open} onClose={onClose} title="New booking" description="For a customer who called or walked in. They get a confirmation on WhatsApp or SMS.">
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        <FormError>{error}</FormError>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Phone number" hint="For example 0803 123 4567" error={errors.phone?.message}>
            {(a) => <Input {...a} type="tel" autoComplete="tel" {...register('phone', { setValueAs: toE164 })} />}
          </Field>
          <Field label="Name (optional)" error={errors.name?.message}>
            {(a) => <Input {...a} autoComplete="name" {...register('name')} />}
          </Field>
        </div>
        {hotel ? (
          <>
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              <Field label="Check-in">
                {(a) => <Input {...a} type="date" min={today} value={checkIn} onChange={(e) => { setCheckIn(e.target.value); setRoom(null); }} />}
              </Field>
              <Field label="Check-out">
                {(a) => <Input {...a} type="date" min={addDays(checkIn, 1)} value={checkOut} onChange={(e) => { setCheckOut(e.target.value); setRoom(null); }} />}
              </Field>
              <Field label="Guests">
                {(a) => <Input {...a} type="number" min={1} max={20} value={guests} onChange={(e) => { setGuests(Math.max(1, Number(e.target.value) || 1)); setRoom(null); }} />}
              </Field>
            </div>
            <StayPicker roomTypeId={room?.roomTypeId ?? ''} checkIn={checkIn} checkOut={checkOut} guests={guests} onPick={setRoom} />
          </>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <Field label="Service">
                {(a) => (
                  <Select {...a} value={serviceId} onChange={(e) => { setServiceId(e.target.value); setSlot(null); setStaffId(''); }}>
                    <option value="">Choose…</option>
                    {(services.data ?? []).filter((s) => s.isActive).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} · {naira(s.priceKobo)}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Staff">
                {(a) => (
                  <Select {...a} value={staffId} onChange={(e) => { setStaffId(e.target.value); setSlot(null); }}>
                    <option value="">Anyone free</option>
                    {staffForService.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label="Day">
                {(a) => <Input {...a} type="date" min={today} value={date} onChange={(e) => { setDate(e.target.value); setSlot(null); }} />}
              </Field>
            </div>
            <SlotPicker serviceId={serviceId} staffId={staffId} date={date} tz={tz} value={slot} onChange={setSlot} />
          </>
        )}
        <Field label="Notes (optional)" error={errors.notes?.message}>
          {(a) => <Textarea {...a} rows={2} className="min-h-16" {...register('notes')} />}
        </Field>
        <DialogActions>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? 'Booking…' : 'Book'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

/** Move a time-slot booking to another free time, or a stay to other dates. */
export function RescheduleDialog({ booking, tz, onClose, onMoved }: { booking: Booking | null; tz: string; onClose: () => void; onMoved?: (b: Booking) => void }) {
  const qc = useQueryClient();
  const today = isoDay(new Date(), tz);
  const [date, setDate] = useState(booking?.startsAt ? isoDay(new Date(booking.startsAt), tz) : today);
  const [staffId, setStaffId] = useState(booking?.resourceId ?? '');
  const [slot, setSlot] = useState<Slot | null>(null);
  const [checkIn, setCheckIn] = useState(booking?.checkInDate?.slice(0, 10) ?? today);
  const [checkOut, setCheckOut] = useState(booking?.checkOutDate?.slice(0, 10) ?? addDays(today, 1));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const resources = useResources();
  if (!booking) return null;
  const stay = !!booking.checkInDate;
  const staff = (resources.data ?? []).filter((r) => r.type !== 'room_category' && r.resourceServices.some((x) => x.serviceId === booking.serviceId));

  async function save() {
    if (!booking) return;
    setError(null);
    let target: BookingTarget;
    if (stay) {
      if (!(checkOut > checkIn)) return setError('Check-out must be after check-in.');
      target = { kind: 'stay', roomTypeId: booking.resourceId, checkIn, checkOut, guests: booking.guests ?? 1, units: booking.units };
    } else {
      if (!slot) return setError('Choose a new time.');
      target = { kind: 'slot', serviceId: booking.serviceId!, startsAt: slot.startsAt, resourceId: slot.resourceId };
    }
    setBusy(true);
    try {
      const r = await api<{ booking: Booking }>(`/admin/bookings/${booking.id}`, { method: 'PATCH', body: { reschedule: target } });
      await qc.invalidateQueries({ queryKey: ['bookings'] });
      await qc.invalidateQueries({ queryKey: ['availability'] });
      onMoved?.(r.booking);
      onClose();
    } catch (e) {
      setError(bookingError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={onClose} title={`Move booking ${booking.refCode}`} description="The customer gets a message with the new time and a new booking reference.">
      <div className="flex flex-col gap-4">
        <FormError>{error}</FormError>
        {stay ? (
          <div className="grid grid-cols-2 gap-4">
            <Field label="Check-in">{(a) => <Input {...a} type="date" min={today} value={checkIn} onChange={(e) => setCheckIn(e.target.value)} />}</Field>
            <Field label="Check-out">{(a) => <Input {...a} type="date" min={addDays(checkIn, 1)} value={checkOut} onChange={(e) => setCheckOut(e.target.value)} />}</Field>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Day">{(a) => <Input {...a} type="date" min={today} value={date} onChange={(e) => { setDate(e.target.value); setSlot(null); }} />}</Field>
              <Field label="Staff">
                {(a) => (
                  <Select {...a} value={staffId} onChange={(e) => { setStaffId(e.target.value); setSlot(null); }}>
                    <option value="">Anyone free</option>
                    {staff.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            </div>
            <SlotPicker serviceId={booking.serviceId ?? ''} staffId={staffId} date={date} tz={tz} value={slot} onChange={setSlot} />
          </>
        )}
        <DialogActions>
          <Button variant="secondary" onClick={onClose}>
            Keep current time
          </Button>
          <Button onClick={save} disabled={busy}>
            {busy ? 'Moving…' : 'Move booking'}
          </Button>
        </DialogActions>
      </div>
    </Dialog>
  );
}
