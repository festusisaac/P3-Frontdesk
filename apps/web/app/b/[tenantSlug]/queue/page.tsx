'use client';
import { useQuery } from '@tanstack/react-query';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { publicJoinQueueSchema } from '@p3/shared';
import { PortalGate, PortalTop } from '@/components/portal';
import { Button, ButtonLink } from '@/components/ui/button';
import { Field, FormError, Input } from '@/components/ui/field';
import { Loading } from '@/components/ui/states';
import { ApiError, errorMessage } from '@/lib/api';
import { toE164 } from '@/lib/format';
import { pub, useBusiness, usePublicServices } from '@/lib/portal';
import { cn } from '@/lib/utils';
import { formResolver } from '@/lib/zod-messages';

const form = z.object({
  name: z.string().trim().min(1, 'Enter your name').max(120),
  phone: z.string().trim().min(1, 'Enter your WhatsApp number'),
  serviceId: z.string(),
});

export default function JoinQueuePage() {
  const { tenantSlug: slug } = useParams<{ tenantSlug: string }>();
  const router = useRouter();
  const biz = useBusiness(slug);
  const services = usePublicServices(slug, !!biz.data?.queueEnabled);
  const state = useQuery({
    queryKey: ['public', slug, 'queue'],
    queryFn: () => pub<{ open: boolean; reason: string | null; ticketsToday: number; cap: number }>(slug, '/queue'),
    refetchInterval: 60_000,
    enabled: !!biz.data,
  });
  const [error, setError] = useState<string>();
  const {
    register,
    handleSubmit,
    watch,
    setError: fieldError,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof form>>({ resolver: formResolver(form), defaultValues: { name: '', phone: '', serviceId: '' } });
  const chosen = watch('serviceId');

  const join = handleSubmit(async (v) => {
    setError(undefined);
    const phone = toE164(v.phone);
    const body = publicJoinQueueSchema.safeParse({ name: v.name, phone, serviceId: v.serviceId || undefined });
    if (!body.success) return fieldError('phone', { message: 'Enter a Nigerian mobile number, like 0803 123 4567' });
    try {
      const r = await pub<{ ticketId: string; token: string }>(slug, '/queue', { method: 'POST', body: body.data });
      router.push(`/b/${slug}/q/${r.ticketId}?t=${encodeURIComponent(r.token)}`);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'ALREADY_IN_QUEUE') setError(`${e.message} Open the link we sent you on WhatsApp to see your place.`);
      else if (e instanceof ApiError && (e.code === 'QUEUE_CLOSED' || e.code === 'QUEUE_FULL')) {
        setError(e.message);
        void state.refetch();
      } else setError(errorMessage(e));
    }
  });

  return (
    <PortalGate q={biz}>
      {() => {
        const b = biz.data!;
        if (!b.queueEnabled)
          return (
            <div className="flex flex-col gap-4">
              <PortalTop slug={slug} business={b.name} title="Join the queue" />
              <p className="text-base">This business doesn’t take walk-ins online.</p>
              <ButtonLink href={`/b/${slug}/book`} className="self-start">
                Book a time instead
              </ButtonLink>
            </div>
          );
        return (
          <form onSubmit={join} noValidate className="flex flex-col gap-5">
            <PortalTop slug={slug} business={b.name} title="Join the queue" />
            {state.isPending ? (
              <Loading />
            ) : state.data && !state.data.open ? (
              <div className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-line bg-card p-4">
                <p className="text-base font-semibold">{state.data.reason ?? 'The queue is closed right now.'}</p>
                <p className="text-base text-ink-soft">Opening hours: {b.hoursSummary}</p>
                <ButtonLink href={`/b/${slug}/book`} variant="secondary" className="self-start">
                  Book a time instead
                </ButtonLink>
              </div>
            ) : (
              <>
                <div className="rounded-[var(--radius-card)] border border-leaf-line bg-leaf p-4 text-deep">
                  <p className="text-base font-semibold">The queue is open.</p>
                  <p className="text-base">Wait anywhere you like. We’ll message you on WhatsApp when it’s almost your turn.</p>
                </div>
                <FormError>{error}</FormError>
                <fieldset className="flex flex-col gap-4" disabled={isSubmitting}>
                  <Field label="Your name" error={errors.name?.message}>
                    {(a) => <Input {...a} autoComplete="name" {...register('name')} />}
                  </Field>
                  <Field label="WhatsApp number" error={errors.phone?.message}>
                    {(a) => <Input {...a} type="tel" inputMode="tel" autoComplete="tel" placeholder="0803 123 4567" {...register('phone')} />}
                  </Field>
                  {(services.data?.length ?? 0) > 0 && (
                    <fieldset>
                      <legend className="mb-2 text-sm font-semibold">What do you need?</legend>
                      <div className="flex flex-wrap gap-2">
                        {[...services.data!.map((s) => [s.id, s.name] as const), ['', 'Not sure yet'] as const].map(([id, name]) => (
                          <label
                            key={id || 'none'}
                            className={cn(
                              'flex min-h-11 cursor-pointer items-center rounded-full border px-4 text-base font-medium has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-deep',
                              chosen === id ? 'border-2 border-deep bg-leaf text-deep' : 'border-field bg-card',
                            )}
                          >
                            <input type="radio" value={id} className="sr-only" {...register('serviceId')} />
                            {name}
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  )}
                </fieldset>
                <Button type="submit" size="lg" block disabled={isSubmitting}>
                  {isSubmitting ? 'Getting your ticket…' : 'Get my ticket'}
                </Button>
              </>
            )}
          </form>
        );
      }}
    </PortalGate>
  );
}
