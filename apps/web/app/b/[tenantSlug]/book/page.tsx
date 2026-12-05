'use client';
import { useMutation } from '@tanstack/react-query';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { otpSendSchema, otpVerifySchema, publicCreateBookingSchema } from '@p3/shared';
import { PortalGate, PortalTop } from '@/components/portal';
import { longDay, SlotChooser, StayChooser, type SlotChoice, type StayChoice } from '@/components/portal-pickers';
import { Button } from '@/components/ui/button';
import { Field, FormError, Input, Select } from '@/components/ui/field';
import { Loading } from '@/components/ui/states';
import { ApiError, errorMessage } from '@/lib/api';
import { naira, phone as fmtPhone, toE164 } from '@/lib/format';
import { minutes, pub, useBusiness, usePublicServices, type PublicBusiness, type PublicService } from '@/lib/portal';
import { formResolver } from '@/lib/zod-messages';

type Choice = { kind: 'slot'; c: SlotChoice; service: PublicService } | { kind: 'stay'; c: StayChoice };

function describe(choice: Choice) {
  if (choice.kind === 'slot') {
    const who = choice.c.staffId ? choice.c.slot.resourceName : 'anyone free';
    return { what: `${choice.service.name} · ${naira(choice.c.slot.priceKobo)}`, when: `${longDay(choice.c.day)} at ${choice.c.slot.label} · ${who}` };
  }
  const n = choice.c.room.nights;
  return {
    what: `${choice.c.room.name} · ${naira(choice.c.room.totalKobo)}`,
    when: `${longDay(choice.c.checkIn)} to ${longDay(choice.c.checkOut)} · ${n} ${n === 1 ? 'night' : 'nights'}, ${choice.c.guests} ${choice.c.guests === 1 ? 'guest' : 'guests'}`,
  };
}

export default function BookPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Book />
    </Suspense>
  );
}

function Book() {
  const { tenantSlug: slug } = useParams<{ tenantSlug: string }>();
  const params = useSearchParams();
  const biz = useBusiness(slug);
  const hotel = biz.data?.vertical === 'hotel';
  const services = usePublicServices(slug, !!biz.data && !hotel);
  const [serviceId, setServiceId] = useState(params.get('service') ?? '');
  const [choice, setChoice] = useState<Choice | null>(null);
  const [confirming, setConfirming] = useState<Choice | null>(null);
  const [taken, setTaken] = useState<string>();
  const service = services.data?.find((s) => s.id === (serviceId || services.data?.[0]?.id));

  if (confirming) {
    return (
      <PortalGate q={biz}>
        {() => (
          <Verify
            biz={biz.data!}
            choice={confirming}
            onBack={(msg) => {
              setConfirming(null);
              setChoice(null);
              setTaken(msg);
            }}
          />
        )}
      </PortalGate>
    );
  }

  return (
    <PortalGate q={biz}>
      {() => {
        const b = biz.data!;
        const summary = choice ? describe(choice) : null;
        return (
          <div className="flex flex-col gap-5">
            <PortalTop
              slug={slug}
              business={b.name}
              title={hotel ? 'Book a room' : 'Pick a time'}
              sub={!hotel && service ? `${service.name} · ${minutes(service.durationMinutes)} · ${service.price}` : hotel ? `Check-in from ${b.checkInTime}, check-out by ${b.checkOutTime}.` : undefined}
            />
            <FormError>{taken}</FormError>
            {hotel ? (
              <StayChooser slug={slug} biz={b} roomId={params.get('room') ?? undefined} onChange={(c) => setChoice(c ? { kind: 'stay', c } : null)} />
            ) : services.isPending ? (
              <Loading />
            ) : !services.data?.length ? (
              <p className="text-base text-ink-soft">Online booking isn’t available yet. Please message us on WhatsApp.</p>
            ) : (
              <>
                <Field label="Service">
                  {(a) => (
                    <Select {...a} value={service?.id} onChange={(e) => setServiceId(e.target.value)}>
                      {services.data.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} · {s.price}
                        </option>
                      ))}
                    </Select>
                  )}
                </Field>
                {service && <SlotChooser key={service.id} slug={slug} biz={b} serviceId={service.id} onChange={(c) => setChoice(c ? { kind: 'slot', c, service } : null)} />}
              </>
            )}
            <div className="sticky bottom-0 -mx-4 mt-2 flex flex-col gap-3 border-t border-line bg-page/95 px-4 pt-4 pb-4 backdrop-blur">
              <p className="text-base font-medium" aria-live="polite">
                {summary ? summary.when : hotel ? 'Choose your dates and a room.' : 'Choose a time.'}
              </p>
              <Button
                size="lg"
                block
                disabled={!choice}
                onClick={() => {
                  setTaken(undefined);
                  setConfirming(choice);
                  window.scrollTo({ top: 0 });
                }}
              >
                Continue
              </Button>
            </div>
          </div>
        );
      }}
    </PortalGate>
  );
}

const detailsForm = z.object({
  name: z.string().trim().min(1, 'Enter your name').max(120),
  phone: z.string().trim().min(1, 'Enter your WhatsApp number'),
  code: z.string(),
});

function Verify({ biz, choice, onBack }: { biz: PublicBusiness; choice: Choice; onBack: (message?: string) => void }) {
  const router = useRouter();
  const { tenantSlug: slug } = useParams<{ tenantSlug: string }>();
  const [sent, setSent] = useState<{ to: string; via: string; devCode?: string } | null>(null);
  const [error, setError] = useState<string>();
  const summary = describe(choice);
  const {
    register,
    handleSubmit,
    getValues,
    setError: fieldError,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof detailsForm>>({ resolver: formResolver(detailsForm), defaultValues: { name: '', phone: '', code: '' } });

  const send = useMutation({
    mutationFn: async () => {
      const to = toE164(getValues('phone'));
      const parsed = otpSendSchema.safeParse({ phone: to });
      if (!parsed.success) throw new Error('PHONE');
      const r = await pub<{ via: string; devCode?: string }>(slug, '/otp/send', { method: 'POST', body: parsed.data });
      return { to, via: r.via, devCode: r.devCode };
    },
    onSuccess: (r) => {
      setError(undefined);
      setSent(r);
    },
    onError: (e) => {
      if (e instanceof Error && e.message === 'PHONE') fieldError('phone', { message: 'Enter a Nigerian mobile number, like 0803 123 4567' });
      else setError(e instanceof ApiError && e.code === 'RATE_LIMITED' ? e.message : errorMessage(e));
    },
  });

  const confirm = handleSubmit(async (v) => {
    setError(undefined);
    if (!sent) return send.mutate();
    if (!/^\d{6}$/.test(v.code.trim())) return fieldError('code', { message: 'Enter the 6-digit code' });
    try {
      const { otpToken } = await pub<{ otpToken: string }>(slug, '/otp/verify', { method: 'POST', body: otpVerifySchema.parse({ phone: sent.to, code: v.code.trim() }) });
      const target =
        choice.kind === 'slot'
          ? { kind: 'slot' as const, serviceId: choice.service.id, startsAt: choice.c.slot.startsAt, resourceId: choice.c.slot.resourceId }
          : { kind: 'stay' as const, roomTypeId: choice.c.room.roomTypeId, checkIn: choice.c.checkIn, checkOut: choice.c.checkOut, guests: choice.c.guests, units: 1 };
      const r = await pub<{ ref: string; token: string }>(slug, '/bookings', { method: 'POST', body: publicCreateBookingSchema.parse({ otpToken, name: v.name, target }) });
      router.push(`/b/${slug}/booking/${r.ref}?t=${encodeURIComponent(r.token)}&new=1`);
    } catch (e) {
      if (e instanceof ApiError && (e.code === 'SLOT_TAKEN' || e.code === 'NO_ROOMS_LEFT')) {
        onBack(e.code === 'SLOT_TAKEN' ? 'Sorry, someone just booked that time. Please pick another.' : 'Sorry, that room has just sold out for those nights. Please choose again.');
      } else if (e instanceof ApiError && e.code === 'OTP_INVALID') fieldError('code', { message: 'That code is wrong or has expired' });
      else setError(errorMessage(e));
    }
  });

  return (
    <form onSubmit={confirm} noValidate className="flex flex-col gap-5">
      <PortalTop slug={slug} business={biz.name} title="Confirm your phone" />
      <section aria-label="Your booking" className="flex flex-col gap-1 rounded-[var(--radius-card)] border border-leaf-line bg-leaf p-4 text-deep">
        <span className="text-sm font-semibold tracking-[0.06em] uppercase">Your booking</span>
        <span className="text-base font-semibold text-ink">{summary.what}</span>
        <span className="text-base text-ink">{summary.when}</span>
        <button type="button" onClick={() => onBack()} className="mt-1 min-h-11 self-start text-sm font-semibold underline underline-offset-4">
          Change
        </button>
      </section>
      <FormError>{error}</FormError>
      <fieldset className="flex flex-col gap-4" disabled={isSubmitting}>
        <legend className="mb-1 font-heading text-base font-semibold tracking-[0.04em] uppercase">Your details</legend>
        <Field label="Your name" error={errors.name?.message}>
          {(a) => <Input {...a} autoComplete="name" {...register('name')} />}
        </Field>
        <Field label="WhatsApp number" error={errors.phone?.message}>
          {(a) => (
            <Input
              {...a}
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              placeholder="0803 123 4567"
              readOnly={!!sent}
              {...register('phone', { onChange: () => sent && setSent(null) })}
            />
          )}
        </Field>
        {sent && (
          <>
            <p className="text-base" role="status">
              We sent a 6-digit code to {fmtPhone(sent.to)} by {sent.via === 'whatsapp' ? 'WhatsApp' : 'SMS'}.
              {sent.devCode && <span className="block text-sm text-ink-soft">Test mode: the code is {sent.devCode}.</span>}
            </p>
            <Field label="Code" error={errors.code?.message}>
              {(a) => <Input {...a} inputMode="numeric" autoComplete="one-time-code" maxLength={6} className="tracking-[0.3em]" autoFocus {...register('code')} />}
            </Field>
            <div className="flex flex-wrap gap-x-4">
              <button type="button" className="min-h-11 text-sm font-semibold text-deep underline underline-offset-4" disabled={send.isPending} onClick={() => send.mutate()}>
                {send.isPending ? 'Sending…' : 'Send the code again'}
              </button>
              <button type="button" className="min-h-11 text-sm font-semibold text-deep underline underline-offset-4" onClick={() => setSent(null)}>
                Change number
              </button>
            </div>
          </>
        )}
      </fieldset>
      <Button type="submit" size="lg" block disabled={isSubmitting || send.isPending}>
        {!sent ? (send.isPending ? 'Sending code…' : 'Send me a code') : isSubmitting ? 'Booking…' : 'Confirm booking'}
      </Button>
      <p className="text-sm text-ink-soft">We only use your number for this booking and reminders. Reply STOP any time.</p>
    </form>
  );
}
