'use client';
import { formResolver } from '@/lib/zod-messages';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState, type ReactNode } from 'react';
import { useFieldArray, useForm } from 'react-hook-form';
import { z } from 'zod';
import {
  kbArticleSchema,
  nairaToKobo,
  ratePlanSchema,
  resourceSchema,
  serviceSchema,
  updateTenantSchema,
  whatsappIntegrationSchema,
  type WeeklyHours,
} from '@p3/shared';
import { Logo, Slant } from '@/components/brand';
import { HoursEditor, hoursProblem } from '@/components/hours-editor';
import { Button, ButtonLink } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { Field, FormError, Input, Textarea } from '@/components/ui/field';
import { ErrorState, Loading } from '@/components/ui/states';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { naira, phone } from '@/lib/format';
import { useKb, useResources, useServices, useTenant } from '@/lib/queries';
import type { Tenant } from '@/lib/types';
import { cn } from '@/lib/utils';

const STEPS = ['Your business', 'Opening hours', 'Services', 'Common questions', 'Connect WhatsApp'] as const;

/** Right-hand panel: what a customer would see on WhatsApp for this step. */
function Preview({ customer, reply, note }: { customer: string; reply: string; note: string }) {
  return (
    <aside className="on-dark flex flex-col gap-3.5 rounded-[var(--radius-card)] bg-ink p-6 text-white lg:sticky lg:top-6">
      <div className="flex items-center gap-2.5">
        <Slant className="h-2 w-6" />
        <h2 className="font-heading text-base font-semibold tracking-[0.04em] uppercase">How customers see it</h2>
      </div>
      <p className="max-w-[90%] self-start rounded-[4px_14px_14px_14px] bg-night px-3 py-2.5 text-base">{customer}</p>
      <p className="max-w-[90%] self-end rounded-[14px_4px_14px_14px] bg-leaf px-3 py-2.5 text-base text-ink">{reply}</p>
      <span className="text-sm text-night-ink">{note}</span>
    </aside>
  );
}

function StepFrame({
  title,
  intro,
  children,
  onBack,
  submitLabel = 'Continue',
  busy,
  error,
  onSubmit,
}: {
  title: string;
  intro: ReactNode;
  children: ReactNode;
  onBack?: () => void;
  submitLabel?: string;
  busy?: boolean;
  error?: string | null;
  onSubmit: (e: React.FormEvent) => void;
}) {
  return (
    <form onSubmit={onSubmit} noValidate className="flex min-w-0 flex-[2_1_480px] flex-col gap-5">
      <div className="flex flex-col gap-2">
        <h1 className="font-heading text-display font-bold uppercase">{title}</h1>
        <p className="text-base text-stone-ink">{intro}</p>
      </div>
      <FormError>{error}</FormError>
      {children}
      <div className="flex justify-between gap-3 border-t border-line pt-5">
        {onBack ? (
          <Button variant="outline" size="lg" className="bg-card" onClick={onBack}>
            Back
          </Button>
        ) : (
          <span />
        )}
        <Button type="submit" size="lg" disabled={busy}>
          {busy ? 'Saving…' : submitLabel}
        </Button>
      </div>
    </form>
  );
}

// ── Step 1: the business ──
const settingsShape = updateTenantSchema.shape.settings.unwrap().shape;
const businessForm = z.object({
  name: updateTenantSchema.shape.name.unwrap(),
  address: settingsShape.address.unwrap().unwrap().min(5, 'Enter the street address customers should come to'),
  city: settingsShape.city.unwrap().unwrap().min(2, 'Enter the city'),
});

function BusinessStep({ tenant, next }: { tenant: Tenant; next: () => void }) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof businessForm>>({
    resolver: formResolver(businessForm),
    defaultValues: { name: tenant.name, address: tenant.settings?.address ?? '', city: tenant.settings?.city ?? '' },
  });
  const save = handleSubmit(async (v) => {
    setError(null);
    try {
      await api('/admin/tenant', { method: 'PATCH', body: { name: v.name, settings: { address: v.address, city: v.city } } });
      await qc.invalidateQueries({ queryKey: ['tenant'] });
      next();
    } catch (e) {
      setError(errorMessage(e));
    }
  });
  return (
    <StepFrame title="Your business" intro="Tell customers who you are and where to find you." onSubmit={save} busy={isSubmitting} error={error}>
      <div className="flex flex-col gap-4 rounded-[var(--radius-card)] border border-line bg-card p-5">
        <Field label="Business name" error={errors.name?.message}>
          {(a) => <Input {...a} autoComplete="organization" {...register('name')} />}
        </Field>
        <Field label="Street address" hint="For example: 12 Admiralty Way, Lekki Phase 1" error={errors.address?.message}>
          {(a) => <Input {...a} autoComplete="street-address" {...register('address')} />}
        </Field>
        <Field label="City" error={errors.city?.message}>
          {(a) => <Input {...a} autoComplete="address-level2" {...register('city')} />}
        </Field>
      </div>
    </StepFrame>
  );
}

// ── Step 2: opening hours ──
function HoursStep({ tenant, next, back }: { tenant: Tenant; next: () => void; back: () => void }) {
  const qc = useQueryClient();
  const [hours, setHours] = useState<WeeklyHours>(tenant.settings?.businessHours ?? {});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    const problem = hoursProblem(hours);
    if (problem) return setError(problem);
    if (!Object.values(hours).some((w) => w && w.length)) return setError('Choose at least one day you are open.');
    setError(null);
    setBusy(true);
    try {
      await api('/admin/tenant', { method: 'PATCH', body: { settings: { businessHours: hours } } });
      await qc.invalidateQueries({ queryKey: ['tenant'] });
      next();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <StepFrame title="Opening hours" intro="Customers can only book inside these hours. Your AI will also tell people when you’re open." onSubmit={save} onBack={back} busy={busy} error={error}>
      <div className="rounded-[var(--radius-card)] border border-line bg-card px-5 py-2">
        <HoursEditor value={hours} onChange={setHours} />
      </div>
    </StepFrame>
  );
}

// ── Step 3: services (salons, clinics, other) or room types (hotels) ──
const serviceRows = z.object({
  rows: z.array(
    z.object({
      name: serviceSchema.shape.name,
      price: z.number({ invalid_type_error: 'Enter a price' }).min(0, 'Enter a price'),
      minutes: z.number({ invalid_type_error: 'Enter minutes' }).int().min(5, 'At least 5 minutes').max(1440),
    }),
  ),
});

function ServicesStep({ next, back }: { next: () => void; back: () => void }) {
  const qc = useQueryClient();
  const services = useServices();
  const [error, setError] = useState<string | null>(null);
  const {
    register,
    control,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof serviceRows>>({ resolver: formResolver(serviceRows), defaultValues: { rows: [] } });
  const { fields, append, remove } = useFieldArray({ control, name: 'rows' });
  const existing = services.data ?? [];

  const save = handleSubmit(async (v) => {
    setError(null);
    if (!existing.length && !v.rows.length) return setError('Add at least one service customers can book.');
    try {
      for (const r of v.rows) {
        const body = serviceSchema.parse({ name: r.name, priceKobo: nairaToKobo(r.price), durationMinutes: r.minutes });
        await api('/admin/services', { method: 'POST', body });
      }
      await qc.invalidateQueries({ queryKey: ['services'] });
      next();
    } catch (e) {
      setError(errorMessage(e));
    }
  });

  return (
    <StepFrame
      title="Add your services"
      intro="List what customers can book. Your AI receptionist will only quote these prices and times."
      onSubmit={save}
      onBack={back}
      busy={isSubmitting}
      error={error}
    >
      {services.isLoading ? (
        <Loading />
      ) : existing.length > 0 ? (
        <div className="flex flex-col gap-2 rounded-[var(--radius-card)] border border-line bg-card p-5">
          <span className="text-sm font-semibold">Already added</span>
          <ul className="flex flex-wrap gap-2">
            {existing.map((s) => (
              <li key={s.id}>
                <Chip tone="good">
                  {s.name} · {naira(s.priceKobo)} · {s.durationMinutes} min
                </Chip>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {fields.map((f, i) => (
        <div key={f.id} className="grid grid-cols-1 gap-3 rounded-[var(--radius-card)] border border-line bg-card p-4 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-start">
          <Field label="Service" error={errors.rows?.[i]?.name?.message}>
            {(a) => <Input {...a} placeholder="Knotless braids" {...register(`rows.${i}.name`)} />}
          </Field>
          <Field label="Price (₦)" error={errors.rows?.[i]?.price?.message}>
            {(a) => <Input {...a} type="number" inputMode="numeric" min={0} placeholder="25000" {...register(`rows.${i}.price`, { valueAsNumber: true })} />}
          </Field>
          <Field label="Minutes" error={errors.rows?.[i]?.minutes?.message}>
            {(a) => <Input {...a} type="number" inputMode="numeric" min={5} placeholder="60" {...register(`rows.${i}.minutes`, { valueAsNumber: true })} />}
          </Field>
          <Button variant="ghost" size="icon" className="sm:mt-7" aria-label={`Remove service ${i + 1}`} onClick={() => remove(i)}>
            <Trash2 strokeWidth={2} aria-hidden />
          </Button>
        </div>
      ))}
      <Button
        variant="ghost"
        className="self-start border-[1.5px] border-dashed border-deep text-deep"
        onClick={() => append({ name: '', price: NaN, minutes: 60 })}
      >
        <Plus strokeWidth={2} aria-hidden />
        {fields.length || existing.length ? 'Add another service' : 'Add a service'}
      </Button>
    </StepFrame>
  );
}

const roomRows = z.object({
  rows: z.array(
    z.object({
      name: resourceSchema.shape.name,
      rooms: z.number({ invalid_type_error: 'Enter how many rooms' }).int().min(1, 'At least 1 room').max(10_000),
      guests: z.number({ invalid_type_error: 'Enter guests' }).int().min(1).max(100),
      price: z.number({ invalid_type_error: 'Enter a price' }).min(0, 'Enter a price'),
    }),
  ),
});

function RoomsStep({ next, back }: { next: () => void; back: () => void }) {
  const qc = useQueryClient();
  const resources = useResources();
  const [error, setError] = useState<string | null>(null);
  const {
    register,
    control,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof roomRows>>({ resolver: formResolver(roomRows), defaultValues: { rows: [] } });
  const { fields, append, remove } = useFieldArray({ control, name: 'rows' });
  const existing = (resources.data ?? []).filter((r) => r.type === 'room_category');

  const save = handleSubmit(async (v) => {
    setError(null);
    if (!existing.length && !v.rows.length) return setError('Add at least one room type guests can book.');
    try {
      for (const r of v.rows) {
        const room = await api<{ id: string }>('/admin/resources', {
          method: 'POST',
          body: resourceSchema.parse({ type: 'room_category', name: r.name, totalUnits: r.rooms, capacity: r.guests }),
        });
        await api('/admin/rate-plans', {
          method: 'POST',
          body: ratePlanSchema.parse({ resourceId: room.id, name: 'Standard rate', nightlyPriceKobo: nairaToKobo(r.price) }),
        });
      }
      await qc.invalidateQueries({ queryKey: ['resources'] });
      next();
    } catch (e) {
      setError(errorMessage(e));
    }
  });

  return (
    <StepFrame title="Add your room types" intro="List the rooms guests can book. Your AI will only quote these nightly prices." onSubmit={save} onBack={back} busy={isSubmitting} error={error}>
      {resources.isLoading ? (
        <Loading />
      ) : existing.length > 0 ? (
        <div className="flex flex-col gap-2 rounded-[var(--radius-card)] border border-line bg-card p-5">
          <span className="text-sm font-semibold">Already added</span>
          <ul className="flex flex-wrap gap-2">
            {existing.map((r) => (
              <li key={r.id}>
                <Chip tone="good">
                  {r.name} · {r.totalUnits ?? 0} rooms
                </Chip>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {fields.map((f, i) => (
        <div key={f.id} className="grid grid-cols-2 gap-3 rounded-[var(--radius-card)] border border-line bg-card p-4 sm:grid-cols-[minmax(0,2fr)_repeat(3,minmax(0,1fr))_auto] sm:items-start">
          <Field label="Room type" className="col-span-2 sm:col-span-1" error={errors.rows?.[i]?.name?.message}>
            {(a) => <Input {...a} placeholder="Deluxe double" {...register(`rows.${i}.name`)} />}
          </Field>
          <Field label="Rooms" error={errors.rows?.[i]?.rooms?.message}>
            {(a) => <Input {...a} type="number" inputMode="numeric" min={1} {...register(`rows.${i}.rooms`, { valueAsNumber: true })} />}
          </Field>
          <Field label="Guests" error={errors.rows?.[i]?.guests?.message}>
            {(a) => <Input {...a} type="number" inputMode="numeric" min={1} {...register(`rows.${i}.guests`, { valueAsNumber: true })} />}
          </Field>
          <Field label="₦ per night" error={errors.rows?.[i]?.price?.message}>
            {(a) => <Input {...a} type="number" inputMode="numeric" min={0} {...register(`rows.${i}.price`, { valueAsNumber: true })} />}
          </Field>
          <Button variant="ghost" size="icon" className="sm:mt-7" aria-label={`Remove room type ${i + 1}`} onClick={() => remove(i)}>
            <Trash2 strokeWidth={2} aria-hidden />
          </Button>
        </div>
      ))}
      <Button
        variant="ghost"
        className="self-start border-[1.5px] border-dashed border-deep text-deep"
        onClick={() => append({ name: '', rooms: 1, guests: 2, price: NaN })}
      >
        <Plus strokeWidth={2} aria-hidden />
        {fields.length || existing.length ? 'Add another room type' : 'Add a room type'}
      </Button>
    </StepFrame>
  );
}

// ── Step 4: common questions ──
const qaRows = z.object({ rows: z.array(kbArticleSchema.pick({ title: true, body: true })) });

function QuestionsStep({ next, back }: { next: () => void; back: () => void }) {
  const qc = useQueryClient();
  const kb = useKb();
  const [error, setError] = useState<string | null>(null);
  const {
    register,
    control,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof qaRows>>({ resolver: formResolver(qaRows), defaultValues: { rows: [] } });
  const { fields, append, remove } = useFieldArray({ control, name: 'rows' });
  const save = handleSubmit(async (v) => {
    setError(null);
    try {
      for (const r of v.rows) await api('/admin/kb', { method: 'POST', body: kbArticleSchema.parse(r) });
      await qc.invalidateQueries({ queryKey: ['kb'] });
      next();
    } catch (e) {
      setError(errorMessage(e));
    }
  });
  return (
    <StepFrame
      title="Common questions"
      intro="Add answers to things customers often ask: parking, payment, what to bring. You can skip this and add them later."
      onSubmit={save}
      onBack={back}
      busy={isSubmitting}
      error={error}
      submitLabel={fields.length ? 'Continue' : 'Skip for now'}
    >
      {kb.data && kb.data.length > 0 && (
        <div className="flex flex-col gap-2 rounded-[var(--radius-card)] border border-line bg-card p-5">
          <span className="text-sm font-semibold">Already added</span>
          <ul className="flex flex-wrap gap-2">
            {kb.data.map((a) => (
              <li key={a.id}>
                <Chip tone="good">{a.title}</Chip>
              </li>
            ))}
          </ul>
        </div>
      )}
      {fields.map((f, i) => (
        <div key={f.id} className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-line bg-card p-4">
          <div className="flex items-start gap-3">
            <Field label="Question" className="flex-1" error={errors.rows?.[i]?.title?.message}>
              {(a) => <Input {...a} placeholder="Is there parking?" {...register(`rows.${i}.title`)} />}
            </Field>
            <Button variant="ghost" size="icon" className="mt-7" aria-label={`Remove question ${i + 1}`} onClick={() => remove(i)}>
              <Trash2 strokeWidth={2} aria-hidden />
            </Button>
          </div>
          <Field label="Answer" error={errors.rows?.[i]?.body?.message}>
            {(a) => <Textarea {...a} placeholder="Yes, free parking is in front of the building." {...register(`rows.${i}.body`)} />}
          </Field>
        </div>
      ))}
      <Button variant="ghost" className="self-start border-[1.5px] border-dashed border-deep text-deep" onClick={() => append({ title: '', body: '' })}>
        <Plus strokeWidth={2} aria-hidden />
        Add a question
      </Button>
    </StepFrame>
  );
}

// ── Step 5: WhatsApp ──
const waForm = whatsappIntegrationSchema.pick({ phoneNumberId: true, wabaId: true, accessToken: true });

function WhatsAppStep({ tenant, back, finish }: { tenant: Tenant; back: () => void; finish: () => void }) {
  const qc = useQueryClient();
  const { session } = useAuth();
  const isOwner = session?.tenant?.role === 'owner';
  const [error, setError] = useState<string | null>(null);
  const [manual, setManual] = useState(false);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof waForm>>({ resolver: formResolver(waForm) });
  const connected = tenant.integrations.whatsappConnected;

  const save = handleSubmit(async (v) => {
    setError(null);
    try {
      await api('/admin/integrations/whatsapp', { method: 'PUT', body: v });
      await qc.invalidateQueries({ queryKey: ['tenant'] });
      setManual(false);
    } catch (e) {
      setError(errorMessage(e));
    }
  });

  return (
    <StepFrame
      title="Connect WhatsApp"
      intro="Your AI receptionist answers on your business WhatsApp number."
      onSubmit={(e) => {
        if (manual) return void save(e);
        e.preventDefault();
        finish();
      }}
      onBack={back}
      busy={isSubmitting}
      error={error}
      submitLabel={manual ? 'Connect number' : 'Finish setup'}
    >
      {connected ? (
        <div className="flex items-start gap-3 rounded-[var(--radius-card)] border border-leaf-line bg-leaf p-5 text-deep">
          <CheckCircle2 className="mt-0.5 size-5 shrink-0" strokeWidth={2} aria-hidden />
          <div className="flex flex-col gap-1">
            <span className="text-base font-semibold">WhatsApp is connected</span>
            <span className="text-base">Customers can message {phone(tenant.integrations.waDisplayPhone) || 'your number'} now.</span>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-line bg-card p-5">
          <span className="text-base font-semibold">P3 Hub connects your number for you</span>
          <p className="text-base text-ink-soft">
            We set up your WhatsApp Business account and cover the messaging costs. Finish setup now; we’ll tell you as soon as your number is live.
          </p>
          {isOwner && !manual && (
            <Button variant="link" className="self-start" onClick={() => setManual(true)}>
              I have my WhatsApp details from P3 Hub
            </Button>
          )}
        </div>
      )}
      {manual && !connected && (
        <div className="flex flex-col gap-4 rounded-[var(--radius-card)] border border-line bg-card p-5">
          <Field label="Phone number ID" hint="From Meta’s WhatsApp API setup page" error={errors.phoneNumberId?.message}>
            {(a) => <Input {...a} inputMode="numeric" {...register('phoneNumberId')} />}
          </Field>
          <Field label="WhatsApp Business account ID" error={errors.wabaId?.message}>
            {(a) => <Input {...a} inputMode="numeric" {...register('wabaId')} />}
          </Field>
          <Field label="Access token" hint="Paste the token P3 Hub gave you" error={errors.accessToken?.message}>
            {(a) => <Input {...a} type="password" autoComplete="off" {...register('accessToken', { setValueAs: (x: string) => x || undefined })} />}
          </Field>
          <Button variant="secondary" className="self-start" onClick={() => setManual(false)}>
            Cancel
          </Button>
        </div>
      )}
    </StepFrame>
  );
}

const PREVIEWS = [
  { customer: 'Where una dey?', reply: 'We’re at 12 Admiralty Way, Lekki Phase 1, Lagos. See you soon!', note: 'Your address is shared when customers ask for directions.' },
  { customer: 'Are you open on Sunday?', reply: 'Sorry, we’re closed on Sundays. We open Monday from 9:00. Shall I book you in?', note: 'Bookings are only offered inside your opening hours.' },
  { customer: 'How much be silk press?', reply: 'A silk press is ₦12,000 and takes about 1 hour 30 minutes. Would you like me to check a time for you?', note: 'You can change services any time under Services.' },
  { customer: 'Is there parking?', reply: 'Yes, free parking is available in front of the building.', note: 'Answers come from your knowledge base, never made up.' },
  { customer: 'Hello, I want to book', reply: 'Hello! I can help with that. What would you like to book?', note: 'Replies arrive on your business number, day and night.' },
];

function Wizard() {
  const router = useRouter();
  const params = useSearchParams();
  const tenant = useTenant();
  const step = Math.min(5, Math.max(1, Number(params.get('step')) || 1));
  const go = (n: number) => router.push(`/dashboard/onboarding?step=${n}`);
  const next = () => go(step + 1);
  const back = () => go(step - 1);
  const t = tenant.data;
  const hotel = t?.vertical === 'hotel';
  const preview = PREVIEWS[step - 1]!;

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex items-center justify-between gap-4 border-b border-line bg-card px-[5%] py-4">
        <Logo width={80} />
        <div className="flex items-center gap-4">
          <span className="text-sm text-stone-ink">
            {t?.name ?? ''} · Step {step} of 5
          </span>
          <Link href="/dashboard" className="flex min-h-11 items-center text-sm font-semibold text-deep">
            Exit setup
          </Link>
        </div>
      </header>
      <main id="main" className="mx-auto flex w-full max-w-[1120px] flex-col gap-7 px-[5%] py-10">
        <ol aria-label="Setup steps" className="grid grid-cols-5 gap-2">
          {STEPS.map((label, i) => {
            const n = i + 1;
            const state = n < step ? 'done' : n === step ? 'current' : 'todo';
            return (
              <li key={label} aria-current={state === 'current' ? 'step' : undefined} className="flex flex-col gap-2">
                <span className={cn('block h-1.5 rounded-full', state === 'done' ? 'bg-deep' : state === 'current' ? 'bg-green' : 'bg-line')} />
                <span
                  className={cn(
                    'hidden text-sm sm:block',
                    state === 'current' ? 'font-bold text-ink' : state === 'done' ? 'font-semibold text-deep' : 'font-medium text-ink-soft',
                  )}
                >
                  {n}. {label === 'Services' && hotel ? 'Room types' : label}
                  {state === 'done' && <span className="sr-only"> (done)</span>}
                </span>
              </li>
            );
          })}
        </ol>
        {tenant.isLoading ? (
          <Loading />
        ) : tenant.error || !t ? (
          <ErrorState error={tenant.error} retry={() => tenant.refetch()} />
        ) : (
          <div className="flex flex-wrap items-start gap-8">
            {step === 1 && <BusinessStep key="1" tenant={t} next={next} />}
            {step === 2 && <HoursStep key="2" tenant={t} next={next} back={back} />}
            {step === 3 && (hotel ? <RoomsStep key="3h" next={next} back={back} /> : <ServicesStep key="3" next={next} back={back} />)}
            {step === 4 && <QuestionsStep key="4" next={next} back={back} />}
            {step === 5 && <WhatsAppStep key="5" tenant={t} back={back} finish={() => router.push('/dashboard')} />}
            <div className="min-w-0 flex-[1_1_300px]">
              <Preview
                {...(hotel && step === 3
                  ? { customer: 'How much is a deluxe room?', reply: 'A Deluxe double is ₦45,000 per night. Which dates would you like?', note: 'You can change room types any time.' }
                  : preview)}
              />
            </div>
          </div>
        )}
        <p className="text-sm text-ink-soft">
          Need a hand? P3 Hub can finish setup with you. <ButtonLink href="/dashboard" variant="link" className="text-sm">Go to the dashboard</ButtonLink>
        </p>
      </main>
    </div>
  );
}

export default function OnboardingPage() {
  return (
    <Suspense>
      <Wizard />
    </Suspense>
  );
}
