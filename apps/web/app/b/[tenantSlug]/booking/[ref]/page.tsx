'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, CheckCircle2 } from 'lucide-react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { publicRescheduleSchema } from '@p3/shared';
import { Slant } from '@/components/brand';
import { PortalGate, PortalTop } from '@/components/portal';
import { SlotChooser, StayChooser, type SlotChoice, type StayChoice } from '@/components/portal-pickers';
import { Button, ButtonLink } from '@/components/ui/button';
import { BookingChip } from '@/components/ui/chip';
import { Dialog, DialogActions } from '@/components/ui/dialog';
import { FormError } from '@/components/ui/field';
import { Loading } from '@/components/ui/states';
import { ApiError, errorMessage } from '@/lib/api';
import { icsFile, pub, useBusiness, type PublicBooking, type PublicBusiness } from '@/lib/portal';

export default function BookingPage() {
  return (
    <Suspense fallback={<Loading />}>
      <ManageBooking />
    </Suspense>
  );
}

function ManageBooking() {
  const { tenantSlug: slug, ref } = useParams<{ tenantSlug: string; ref: string }>();
  const params = useSearchParams();
  const token = params.get('t') ?? '';
  const fresh = params.get('new') === '1';
  const biz = useBusiness(slug);
  const booking = useQuery({
    queryKey: ['public', slug, 'booking', ref, token],
    queryFn: () => pub<PublicBooking>(slug, `/bookings/${encodeURIComponent(ref)}?t=${encodeURIComponent(token)}`),
    enabled: !!token,
    retry: false,
  });

  if (!token || booking.isError) {
    const gone = !token || (booking.error instanceof ApiError && booking.error.status === 404);
    return (
      <div className="flex flex-col gap-3 py-6">
        <h1 className="font-heading text-display font-bold uppercase">{gone ? 'Booking not found' : 'Something went wrong'}</h1>
        <p className="text-base text-ink-soft">
          {gone ? 'This link is incomplete or has been replaced (for example after changing the time). Use the latest link we sent you on WhatsApp.' : errorMessage(booking.error)}
        </p>
        <ButtonLink href={`/b/${slug}`} variant="secondary" className="self-start">
          Go to the business page
        </ButtonLink>
      </div>
    );
  }

  return (
    <PortalGate q={biz}>
      {() => (booking.isPending ? <Loading /> : <Details biz={biz.data!} b={booking.data!} token={token} fresh={fresh} />)}
    </PortalGate>
  );
}

function Details({ biz, b, token, fresh }: { biz: PublicBusiness; b: PublicBooking; token: string; fresh: boolean }) {
  const qc = useQueryClient();
  const { tenantSlug: slug } = useParams<{ tenantSlug: string }>();
  const [changing, setChanging] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string>();
  const hotel = !!b.check_in;
  const active = b.status === 'CONFIRMED';
  const first = b.customer_name?.split(' ')[0];

  const cancel = useMutation({
    mutationFn: () => pub(slug, `/bookings/${encodeURIComponent(b.booking_ref)}/cancel?t=${encodeURIComponent(token)}`, { method: 'POST' }),
    onSuccess: async () => {
      setCancelling(false);
      await qc.invalidateQueries({ queryKey: ['public', slug, 'booking'] });
    },
    onError: (e) => {
      setCancelling(false);
      setError(errorMessage(e));
    },
  });

  const addToCalendar = () => {
    const url = URL.createObjectURL(icsFile(b, biz));
    const a = document.createElement('a');
    a.href = url;
    a.download = `${b.booking_ref}.ics`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (changing) return <ChangeTime biz={biz} b={b} token={token} onCancel={() => setChanging(false)} />;

  const rows: [string, string][] = [
    ['Reference', b.booking_ref],
    [hotel ? 'Room' : 'Service', b.what],
    ['When', b.when],
    ['Price', `${b.price}, pay at ${hotel ? 'the hotel' : biz.vertical === 'clinic' ? 'the clinic' : 'the salon'}`],
  ];
  if (biz.address) rows.push(['Where', biz.address]);

  return (
    <div className="flex flex-col gap-5">
      {fresh && active ? (
        <header className="flex flex-col gap-3 pt-2">
          <CheckCircle2 className="size-10 text-green" strokeWidth={2} aria-hidden />
          <h1 className="font-heading text-display leading-none font-bold uppercase">You’re booked{first ? `, ${first}` : ''}</h1>
          <p className="text-base text-ink-soft">We’ve sent the details to your WhatsApp. We’ll remind you before your visit.</p>
        </header>
      ) : (
        <PortalTop slug={slug} business={biz.name} title="Your booking" />
      )}
      <div className="flex items-center gap-2">
        <BookingChip status={b.status} />
      </div>
      <dl className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-card">
        {rows.map(([k, v]) => (
          <div key={k} className="flex gap-4 border-t border-line-soft px-4 py-3 first:border-t-0">
            <dt className="w-24 shrink-0 text-ink-soft">{k}</dt>
            <dd className="font-medium">{v}</dd>
          </div>
        ))}
      </dl>
      <FormError>{error}</FormError>
      {active && (
        <div className="flex flex-col gap-3">
          <Button variant="secondary" size="lg" block onClick={addToCalendar}>
            <CalendarPlus strokeWidth={2} aria-hidden /> Add to my calendar
          </Button>
          <div className="grid grid-cols-2 gap-3">
            <Button variant="outline" size="lg" onClick={() => setChanging(true)}>
              {hotel ? 'Change dates' : 'Change time'}
            </Button>
            <Button variant="destructive-outline" size="lg" onClick={() => setCancelling(true)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {b.status === 'CANCELLED' && (
        <ButtonLink href={`/b/${slug}/book`} size="lg" block>
          Book again
        </ButtonLink>
      )}
      <p className="text-sm text-ink-soft">
        {b.cancellation_policy ? `${b.cancellation_policy} ` : ''}Save this page: it’s how you manage your booking.
      </p>
      <Dialog open={cancelling} onClose={() => setCancelling(false)} title="Cancel this booking?" description={b.cancellation_policy ?? undefined}>
        <DialogActions>
          <Button variant="secondary" onClick={() => setCancelling(false)}>
            Keep it
          </Button>
          <Button variant="destructive" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
            {cancel.isPending ? 'Cancelling…' : 'Cancel booking'}
          </Button>
        </DialogActions>
      </Dialog>
    </div>
  );
}

function ChangeTime({ biz, b, token, onCancel }: { biz: PublicBusiness; b: PublicBooking; token: string; onCancel: () => void }) {
  const router = useRouter();
  const { tenantSlug: slug } = useParams<{ tenantSlug: string }>();
  const [slot, setSlot] = useState<SlotChoice | null>(null);
  const [stay, setStay] = useState<StayChoice | null>(null);
  const [error, setError] = useState<string>();
  const hotel = !!b.check_in;

  const move = useMutation({
    mutationFn: () => {
      const target = hotel
        ? { kind: 'stay' as const, roomTypeId: stay!.room.roomTypeId, checkIn: stay!.checkIn, checkOut: stay!.checkOut, guests: stay!.guests, units: b.units }
        : { kind: 'slot' as const, serviceId: b.service_id!, startsAt: slot!.slot.startsAt, resourceId: slot!.slot.resourceId };
      return pub<{ ref: string; token: string }>(slug, `/bookings/${encodeURIComponent(b.booking_ref)}/reschedule?t=${encodeURIComponent(token)}`, {
        method: 'POST',
        body: publicRescheduleSchema.parse({ target }),
      });
    },
    // Moving a booking gives it a new reference and link.
    onSuccess: (r) => router.replace(`/b/${slug}/booking/${r.ref}?t=${encodeURIComponent(r.token)}`),
    onError: (e) =>
      setError(
        e instanceof ApiError && e.code === 'SLOT_TAKEN'
          ? 'Sorry, someone just booked that time. Please pick another.'
          : e instanceof ApiError && e.code === 'NO_ROOMS_LEFT'
            ? 'Sorry, that room is full for those nights.'
            : errorMessage(e),
      ),
  });

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-col gap-1.5">
        <Slant />
        <h1 className="font-heading text-display leading-none font-bold uppercase">{hotel ? 'Change dates' : 'Change time'}</h1>
        <p className="text-base text-ink-soft">Now: {b.when}</p>
      </header>
      <FormError>{error}</FormError>
      {hotel ? (
        <StayChooser slug={slug} biz={biz} roomId={b.room_type_id ?? undefined} onChange={setStay} />
      ) : b.service_id ? (
        <SlotChooser slug={slug} biz={biz} serviceId={b.service_id} onChange={setSlot} />
      ) : (
        <p className="text-base">This booking can’t be moved online. Please message us.</p>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Button variant="secondary" size="lg" onClick={onCancel}>
          Back
        </Button>
        <Button size="lg" disabled={!(hotel ? stay : slot) || move.isPending} onClick={() => move.mutate()}>
          {move.isPending ? 'Moving…' : 'Move booking'}
        </Button>
      </div>
    </div>
  );
}
