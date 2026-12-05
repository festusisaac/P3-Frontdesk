'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Plus, RefreshCw, Send, X } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { queueSettingsSchema, updateTenantSchema, whatsappIntegrationSchema, type WeeklyHours } from '@p3/shared';
import { PageHeader } from '@/components/brand';
import { HoursEditor, hoursProblem } from '@/components/hours-editor';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle, StatTile } from '@/components/ui/card';
import { Chip, TemplateChip } from '@/components/ui/chip';
import { Dialog, DialogActions } from '@/components/ui/dialog';
import { Checkbox, Field, FormError, Input, Select, Textarea } from '@/components/ui/field';
import { ErrorState, Loading } from '@/components/ui/states';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useAuth, useCan } from '@/lib/auth';
import { isoDay, phone, toE164 } from '@/lib/format';
import { useTenant } from '@/lib/queries';
import type { ReportSummary, Tenant, TemplateStatus } from '@/lib/types';
import { cn } from '@/lib/utils';
import { formResolver } from '@/lib/zod-messages';

const TABS = [
  ['profile', 'Business profile'],
  ['whatsapp', 'WhatsApp and AI'],
  ['queue', 'Reminders and queue'],
  ['plan', 'Plan and usage'],
] as const;
type Tab = (typeof TABS)[number][0];

const num = (msg: string) => z.number({ invalid_type_error: msg }).int('Use a whole number');

/** Saved settings messages, shared by every form on the page. */
function Saved({ show }: { show: boolean }) {
  return show ? (
    <p role="status" className="text-sm font-medium text-deep">
      Saved.
    </p>
  ) : null;
}

export default function SettingsPage() {
  return (
    <Suspense>
      <Settings />
    </Suspense>
  );
}

function Settings() {
  const params = useSearchParams();
  const tab = (TABS.find(([k]) => k === params.get('tab'))?.[0] ?? 'profile') as Tab;
  const tenant = useTenant();

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Settings" />
      <nav aria-label="Settings sections" className="-mx-1 flex gap-1 overflow-x-auto border-b border-line px-1">
        {TABS.map(([k, label]) => (
          <Link
            key={k}
            href={`/dashboard/settings?tab=${k}`}
            aria-current={tab === k ? 'page' : undefined}
            className={cn(
              'flex min-h-11 items-center border-b-[3px] px-3 text-base font-semibold whitespace-nowrap',
              tab === k ? 'border-green text-ink' : 'border-transparent text-ink-soft hover:text-ink',
            )}
          >
            {label}
          </Link>
        ))}
      </nav>
      {tenant.isPending ? (
        <Loading />
      ) : tenant.isError ? (
        <ErrorState error={tenant.error} retry={() => void tenant.refetch()} />
      ) : tab === 'profile' ? (
        <Profile t={tenant.data} />
      ) : tab === 'whatsapp' ? (
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-2">
          <div className="flex flex-col gap-6">
            <WhatsAppCard t={tenant.data} />
            <Templates t={tenant.data} />
          </div>
          <AiSettings t={tenant.data} />
        </div>
      ) : tab === 'queue' ? (
        <ReminderAndQueue t={tenant.data} />
      ) : (
        <PlanUsage t={tenant.data} />
      )}
    </div>
  );
}

type T = Tenant & { updatedAt?: string };

/** PATCH /tenant, then refresh everything that shows business details. */
function useSaveTenant() {
  const qc = useQueryClient();
  return async (body: z.infer<typeof updateTenantSchema>) => {
    await api('/admin/tenant', { method: 'PATCH', body: updateTenantSchema.parse(body) });
    await qc.invalidateQueries({ queryKey: ['tenant'] });
  };
}

// ── Business profile ──

const profileForm = z.object({
  name: z.string().trim().min(2, 'Enter your business name').max(120),
  address: z.string().trim().max(300),
  city: z.string().trim().max(80),
  timezone: z.string().min(3),
  checkInTime: z.string(),
  checkOutTime: z.string(),
});

const ZONES = ['Africa/Lagos', 'Africa/Accra', 'Africa/Nairobi', 'Africa/Johannesburg', 'Europe/London'];

function Profile({ t }: { t: T }) {
  const can = useCan()('manageCatalog');
  const save = useSaveTenant();
  const hotel = t.vertical === 'hotel';
  const s = t.settings!;
  const [hours, setHours] = useState<WeeklyHours>(s.businessHours);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof profileForm>>({
    resolver: formResolver(profileForm),
    defaultValues: { name: t.name, address: s.address ?? '', city: s.city ?? '', timezone: t.timezone, checkInTime: s.checkInTime, checkOutTime: s.checkOutTime },
  });

  const submit = handleSubmit(async (v) => {
    setError(undefined);
    setSaved(false);
    const p = hoursProblem(hours);
    if (p) return setError(p);
    try {
      await save({
        name: v.name,
        timezone: v.timezone,
        settings: {
          address: v.address || null,
          city: v.city || null,
          businessHours: hours,
          ...(hotel ? { checkInTime: v.checkInTime, checkOutTime: v.checkOutTime } : {}),
        },
      });
      setSaved(true);
    } catch (e) {
      setError(errorMessage(e));
    }
  });

  return (
    <form onSubmit={submit} noValidate className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-2">
      <Card className="flex flex-col gap-4">
        <CardTitle>Your business</CardTitle>
        <fieldset disabled={!can || isSubmitting} className="flex flex-col gap-4">
          <Field label="Business name" error={errors.name?.message}>
            {(a) => <Input {...a} {...register('name')} />}
          </Field>
          <Field label="Address" hint="The AI shares this when customers ask for directions." error={errors.address?.message}>
            {(a) => <Input {...a} {...register('address')} />}
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="City" error={errors.city?.message}>
              {(a) => <Input {...a} {...register('city')} />}
            </Field>
            <Field label="Time zone">
              {(a) => (
                <Select {...a} {...register('timezone')}>
                  {[...new Set([t.timezone, ...ZONES])].map((z) => (
                    <option key={z} value={z}>
                      {z.replace('_', ' ')}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
          {hotel && (
            <div className="grid grid-cols-2 gap-3">
              <Field label="Check-in from">{(a) => <Input {...a} type="time" {...register('checkInTime')} />}</Field>
              <Field label="Check-out by">{(a) => <Input {...a} type="time" {...register('checkOutTime')} />}</Field>
            </div>
          )}
          <p className="text-sm text-ink-soft">
            Your booking page: <span className="font-semibold break-all text-ink">{t.publicUrl.replace(/^https?:\/\//, '')}</span>
          </p>
        </fieldset>
      </Card>
      <Card className="flex flex-col gap-4">
        <CardTitle>{hotel ? 'Front desk hours' : 'Opening hours'}</CardTitle>
        <HoursEditor value={hours} onChange={setHours} disabled={!can || isSubmitting} />
        <FormError>{error}</FormError>
        <Saved show={saved} />
        {can && (
          <Button type="submit" className="self-start" disabled={isSubmitting}>
            {isSubmitting ? 'Saving…' : 'Save changes'}
          </Button>
        )}
      </Card>
    </form>
  );
}

// ── WhatsApp ──

interface SignupConfig {
  enabled: boolean;
  appId: string;
  configId: string | null;
  graphVersion: string;
  login: Record<'cloud' | 'coexistence', Record<string, unknown>>;
  completeEndpoint: string;
}
declare global {
  interface Window {
    FB?: {
      init(o: Record<string, unknown>): void;
      login(cb: (r: { authResponse?: { code?: string } }) => void, o: Record<string, unknown>): void;
    };
    fbAsyncInit?: () => void;
  }
}

/** Load Meta's JavaScript SDK once. */
function loadFacebook(appId: string, version: string) {
  return new Promise<void>((resolve, reject) => {
    if (window.FB) return resolve();
    window.fbAsyncInit = () => {
      window.FB!.init({ appId, autoLogAppEvents: true, xfbml: false, version });
      resolve();
    };
    const s = document.createElement('script');
    s.src = 'https://connect.facebook.net/en_US/sdk.js';
    s.async = true;
    s.crossOrigin = 'anonymous';
    s.onerror = () => reject(new Error('We couldn’t load Meta’s sign-in. Check your connection, or turn off blockers for this page.'));
    document.body.appendChild(s);
  });
}

/** Meta's Embedded Signup popup: the owner signs in to Facebook and picks their WhatsApp number. */
function ConnectButton({ config, mode }: { config: SignupConfig; mode: 'cloud' | 'coexistence' }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const info = useRef<{ wabaId?: string; phoneNumberId?: string; businessId?: string }>({});

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!/(^|\.)facebook\.com$/.test(new URL(e.origin).hostname)) return;
      try {
        const d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
        if (d?.type === 'WA_EMBEDDED_SIGNUP' && String(d.event).startsWith('FINISH')) {
          info.current = { wabaId: d.data?.waba_id, phoneNumberId: d.data?.phone_number_id, businessId: d.data?.business_id };
        }
      } catch {
        // Other messages from Facebook are not for us.
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const start = async () => {
    setError(undefined);
    setBusy(true);
    try {
      await loadFacebook(config.appId, config.graphVersion);
      const code = await new Promise<string | undefined>((resolve) => window.FB!.login((r) => resolve(r.authResponse?.code), config.login[mode]));
      if (!code) throw new Error('Connection was cancelled. Try again when you’re ready.');
      // The number details arrive by postMessage just before the login callback; give them a moment.
      for (let i = 0; i < 20 && !info.current.wabaId; i++) await new Promise((r) => setTimeout(r, 150));
      if (!info.current.wabaId) throw new Error('Meta didn’t tell us which WhatsApp account you picked. Please try again.');
      await api(config.completeEndpoint.replace(/^\/api/, ''), {
        method: 'POST',
        body: { code, mode, wabaId: info.current.wabaId, phoneNumberId: info.current.phoneNumberId, businessId: info.current.businessId },
      });
      await qc.invalidateQueries({ queryKey: ['tenant'] });
      await qc.invalidateQueries({ queryKey: ['templates'] });
    } catch (e) {
      setError(e instanceof ApiError || e instanceof TypeError ? errorMessage(e) : e instanceof Error ? e.message : errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2">
      <Button onClick={() => void start()} disabled={busy} className="self-start">
        {busy ? 'Connecting…' : mode === 'cloud' ? 'Connect WhatsApp' : 'Connect the WhatsApp Business app'}
      </Button>
      <FormError>{error}</FormError>
    </div>
  );
}

function WhatsAppCard({ t }: { t: T }) {
  const can = useCan()('manageIntegrations');
  const { session } = useAuth();
  const isOwner = session?.tenant?.role === 'owner';
  const i = t.integrations;
  const [manual, setManual] = useState(false);
  const config = useQuery({
    queryKey: ['wa-signup-config'],
    queryFn: () => api<SignupConfig>('/admin/integrations/whatsapp/signup-config'),
    enabled: can && !i.whatsappConnected,
  });

  return (
    <Card>
      <CardHeader title="WhatsApp" action={i.whatsappConnected ? <Chip tone="good">Connected</Chip> : <Chip tone="bad">Not connected</Chip>} />
      {i.whatsappConnected ? (
        <dl className="flex flex-col">
          {[
            ['Number', phone(i.waDisplayPhone) || '—'],
            ['Phone number ID', i.waPhoneNumberId ?? '—'],
            ['Business account ID', i.waWabaId ?? '—'],
            ['Access token', 'Saved and encrypted'],
            ['Message costs', i.billing.status === 'active' || i.billing.status === 'attached' ? 'Paid by P3 Hub' : i.billing.error ? 'Needs attention' : 'Set up by P3 Hub'],
          ].map(([k, v]) => (
            <div key={k} className="flex flex-wrap justify-between gap-x-4 border-t border-line-soft py-2.5 first:border-t-0">
              <dt className="text-ink-soft">{k}</dt>
              <dd className="font-medium break-all">{v}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <div className="flex flex-col gap-4">
          <p className="text-base text-ink-soft">Connect your business number so the AI can answer customers on WhatsApp.</p>
          {can && config.data?.enabled && (
            <div className="flex flex-col gap-3">
              <ConnectButton config={config.data} mode="cloud" />
              <p className="text-sm text-ink-soft">Already use the WhatsApp Business app on your phone? You can keep it and connect it too.</p>
              <ConnectButton config={config.data} mode="coexistence" />
            </div>
          )}
          {can && config.data && !config.data.enabled && <p className="text-base">P3 Hub connects your number for you. We’ll let you know when it’s live.</p>}
          {!can && <p className="text-base">Ask the business owner to connect WhatsApp.</p>}
        </div>
      )}
      {isOwner && (
        <Button variant="link" className="mt-3" onClick={() => setManual(true)}>
          {i.whatsappConnected ? 'Update connection details' : 'I have my WhatsApp details from P3 Hub'}
        </Button>
      )}
      <ManualDialog t={t} open={manual} onClose={() => setManual(false)} />
    </Card>
  );
}

const manualForm = z.object({
  phoneNumberId: z.string().trim().regex(/^\d{5,40}$/, 'Use the number ID from Meta (digits only)'),
  wabaId: z.string().trim().regex(/^\d{5,40}$/, 'Use the account ID from Meta (digits only)'),
  accessToken: z.string().trim(),
  termiiSenderId: z.string().trim().max(11, 'Use 11 characters or fewer'),
});

function ManualDialog({ t, open, onClose }: { t: T; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const i = t.integrations;
  const [error, setError] = useState<string>();
  const {
    register,
    handleSubmit,
    setError: fieldError,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof manualForm>>({
    resolver: formResolver(manualForm),
    values: { phoneNumberId: i.waPhoneNumberId ?? '', wabaId: i.waWabaId ?? '', accessToken: '', termiiSenderId: i.termiiSenderId ?? '' },
  });
  const submit = handleSubmit(async (v) => {
    setError(undefined);
    if (!v.accessToken && !i.whatsappConnected) return fieldError('accessToken', { message: 'Paste the access token' });
    if (v.accessToken && v.accessToken.length < 20) return fieldError('accessToken', { message: 'That token looks too short' });
    try {
      await api('/admin/integrations/whatsapp', {
        method: 'PUT',
        body: whatsappIntegrationSchema.parse({
          phoneNumberId: v.phoneNumberId,
          wabaId: v.wabaId,
          accessToken: v.accessToken || undefined,
          termiiSenderId: v.termiiSenderId || null,
        }),
      });
      await Promise.all([qc.invalidateQueries({ queryKey: ['tenant'] }), qc.invalidateQueries({ queryKey: ['templates'] })]);
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  });
  return (
    <Dialog open={open} onClose={onClose} title="WhatsApp connection details" description="We check these with Meta before saving. The token is stored encrypted.">
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        <FormError>{error}</FormError>
        <Field label="Phone number ID" error={errors.phoneNumberId?.message}>
          {(a) => <Input {...a} inputMode="numeric" {...register('phoneNumberId')} />}
        </Field>
        <Field label="WhatsApp Business account ID" error={errors.wabaId?.message}>
          {(a) => <Input {...a} inputMode="numeric" {...register('wabaId')} />}
        </Field>
        <Field label="Access token" hint={i.whatsappConnected ? 'Leave empty to keep the saved token.' : 'Paste the token P3 Hub gave you.'} error={errors.accessToken?.message}>
          {(a) => <Input {...a} type="password" autoComplete="off" {...register('accessToken')} />}
        </Field>
        <Field label="SMS sender name (optional)" hint="Up to 11 letters. Used when WhatsApp can’t be." error={errors.termiiSenderId?.message}>
          {(a) => <Input {...a} {...register('termiiSenderId')} />}
        </Field>
        <DialogActions>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? 'Checking with Meta…' : 'Save'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

const TEMPLATE_LABEL: Record<string, string> = {
  booking_confirmed: 'Booking confirmed',
  booking_reminder: 'Booking reminder',
  booking_cancelled: 'Booking cancelled',
  queue_almost_your_turn: 'Almost your turn',
  queue_called: 'Your turn now',
};

function Templates({ t }: { t: T }) {
  const qc = useQueryClient();
  const can = useCan()('manageIntegrations');
  const [error, setError] = useState<string>();
  const [testing, setTesting] = useState(false);
  const connected = t.integrations.whatsappConnected;
  const list = useQuery({
    queryKey: ['templates'],
    queryFn: () => api<TemplateStatus>('/admin/integrations/whatsapp/templates'),
    enabled: can && connected,
  });
  const run = useMutation({
    mutationFn: (what: 'sync' | 'submit') =>
      api(`/admin/integrations/whatsapp/templates/${what}`, { method: 'POST', body: what === 'submit' ? { resubmit: true } : undefined }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['templates'] }),
    onError: (e) => setError(errorMessage(e)),
  });
  if (!can || !connected) return null;
  const needsResubmit = list.data?.templates.some((x) => ['REJECTED', 'PAUSED', 'DISABLED', 'NOT_SUBMITTED'].includes(x.status ?? 'NOT_SUBMITTED'));

  return (
    <Card>
      <CardHeader title="Reminder templates" action={list.data && <span className="text-sm text-ink-soft">{list.data.approved} of {list.data.required} approved</span>} />
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorState error={list.error} retry={() => void list.refetch()} />
      ) : (
        <ul className="flex flex-col">
          {list.data.templates.map((x) => (
            <li key={x.name} className="flex items-center justify-between gap-3 border-t border-line-soft py-2.5 first:border-t-0">
              <span className="flex flex-col">
                <span className="font-medium">{TEMPLATE_LABEL[x.name] ?? x.name}</span>
                {x.rejectedReason && <span className="text-sm text-danger">{x.rejectedReason}</span>}
              </span>
              <TemplateChip status={x.status} />
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-sm text-ink-soft">When a template isn’t approved, reminders go by SMS instead.</p>
      <FormError>{error}</FormError>
      <div className="mt-4 flex flex-wrap gap-3">
        <Button variant="secondary" disabled={run.isPending} onClick={() => run.mutate('sync')}>
          <RefreshCw strokeWidth={2} aria-hidden className={cn(run.isPending && run.variables === 'sync' && 'animate-spin')} /> Check status with Meta
        </Button>
        {needsResubmit && (
          <Button variant="secondary" disabled={run.isPending} onClick={() => run.mutate('submit')}>
            Send templates to Meta again
          </Button>
        )}
        <Button variant="secondary" onClick={() => setTesting(true)}>
          <Send strokeWidth={2} aria-hidden /> Send test message
        </Button>
      </div>
      <TestMessage t={t} open={testing} onClose={() => setTesting(false)} />
    </Card>
  );
}

function TestMessage({ t, open, onClose }: { t: T; open: boolean; onClose: () => void }) {
  const [to, setTo] = useState('');
  const [error, setError] = useState<string>();
  const [sent, setSent] = useState(false);
  const send = useMutation({
    // The connect route sends an optional test message; with the saved IDs and no token it keeps everything as it is.
    mutationFn: () =>
      api('/admin/integrations/whatsapp', {
        method: 'PUT',
        body: whatsappIntegrationSchema.parse({ phoneNumberId: t.integrations.waPhoneNumberId, wabaId: t.integrations.waWabaId, testTo: toE164(to) }),
      }),
    onSuccess: () => setSent(true),
    onError: (e) => setError(errorMessage(e)),
  });
  const close = () => {
    setSent(false);
    setError(undefined);
    onClose();
  };
  return (
    <Dialog open={open} onClose={close} title="Send a test message" description="We send a short WhatsApp message from your business number.">
      {sent ? (
        <div className="flex flex-col gap-4">
          <p className="flex items-center gap-2 text-base text-deep">
            <CheckCircle2 className="size-5" strokeWidth={2} aria-hidden /> Sent. Check WhatsApp on {phone(toE164(to))}.
          </p>
          <DialogActions>
            <Button onClick={close}>Done</Button>
          </DialogActions>
        </div>
      ) : (
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            setError(undefined);
            if (!/^\+\d{10,15}$/.test(toE164(to))) return setError('Enter a phone number, like 0803 123 4567.');
            send.mutate();
          }}
        >
          <FormError>{error}</FormError>
          <Field label="Send to">{(a) => <Input {...a} type="tel" inputMode="tel" autoComplete="tel" placeholder="0803 123 4567" value={to} onChange={(e) => setTo(e.target.value)} />}</Field>
          <DialogActions>
            <Button variant="secondary" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={send.isPending}>
              {send.isPending ? 'Sending…' : 'Send'}
            </Button>
          </DialogActions>
        </form>
      )}
    </Dialog>
  );
}

// ── AI receptionist ──

const aiForm = z.object({
  aiTone: z.string().max(60),
  ownerAlertPhone: z.string().trim(),
  handoffAutoReleaseHours: num('Enter a number of hours').min(1, 'At least 1 hour').max(168, 'At most 168 hours (a week)'),
  cancellationPolicyText: z.string().max(1000),
});

function AiSettings({ t }: { t: T }) {
  const can = useCan()('manageCatalog');
  const save = useSaveTenant();
  const s = t.settings!;
  const [keywords, setKeywords] = useState<string[]>(s.handoffKeywords);
  const [word, setWord] = useState('');
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const {
    register,
    handleSubmit,
    setError: fieldError,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof aiForm>>({
    resolver: formResolver(aiForm),
    defaultValues: {
      aiTone: s.aiTone,
      ownerAlertPhone: s.ownerAlertPhone ? phone(s.ownerAlertPhone) : '',
      handoffAutoReleaseHours: s.handoffAutoReleaseHours,
      cancellationPolicyText: s.cancellationPolicyText ?? '',
    },
  });
  const addWord = () => {
    const w = word.trim().toLowerCase();
    if (w.length < 2) return;
    if (!keywords.includes(w)) setKeywords([...keywords, w].slice(0, 30));
    setWord('');
  };

  const submit = handleSubmit(async (v) => {
    setError(undefined);
    setSaved(false);
    const alert = v.ownerAlertPhone ? toE164(v.ownerAlertPhone) : null;
    if (alert && !/^\+\d{10,15}$/.test(alert)) return fieldError('ownerAlertPhone', { message: 'Enter a phone number, like 0803 123 4567' });
    try {
      await save({
        settings: {
          aiTone: v.aiTone,
          ownerAlertPhone: alert,
          handoffKeywords: keywords,
          handoffAutoReleaseHours: v.handoffAutoReleaseHours,
          cancellationPolicyText: v.cancellationPolicyText.trim() || null,
        },
      });
      setSaved(true);
    } catch (e) {
      setError(errorMessage(e));
    }
  });
  const tones = [
    ['friendly', 'Warm and friendly'],
    ['short and formal', 'Short and formal'],
  ];

  return (
    <Card>
      <CardTitle className="mb-4">AI receptionist</CardTitle>
      <form onSubmit={submit} noValidate>
        <fieldset disabled={!can || isSubmitting} className="flex flex-col gap-4">
          <Field label="Tone">
            {(a) => (
              <Select {...a} {...register('aiTone')}>
                {!tones.some(([k]) => k === s.aiTone) && <option value={s.aiTone}>{s.aiTone}</option>}
                {tones.map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-semibold">Words that hand the chat to staff</legend>
            {keywords.length > 0 ? (
              <ul className="flex flex-wrap gap-2">
                {keywords.map((k) => (
                  <li key={k}>
                    <span className="inline-flex min-h-9 items-center gap-1 rounded-full border border-field py-0.5 pr-1 pl-3 text-sm font-medium">
                      {k}
                      <button
                        type="button"
                        className="flex size-8 items-center justify-center rounded-full hover:bg-stone"
                        aria-label={`Remove ${k}`}
                        onClick={() => setKeywords(keywords.filter((x) => x !== k))}
                      >
                        <X className="size-4" strokeWidth={2} aria-hidden />
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-ink-soft">None yet. The AI still passes chats on when someone asks for a person.</p>
            )}
            <div className="flex gap-2">
              <label htmlFor="new-word" className="sr-only">
                New word
              </label>
              <Input
                id="new-word"
                value={word}
                placeholder="For example, manager"
                onChange={(e) => setWord(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addWord();
                  }
                }}
              />
              <Button variant="secondary" onClick={addWord}>
                <Plus strokeWidth={2} aria-hidden /> Add word
              </Button>
            </div>
          </fieldset>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Owner alert phone" hint="We message this number when a chat needs you." error={errors.ownerAlertPhone?.message}>
              {(a) => <Input {...a} type="tel" inputMode="tel" placeholder="0803 123 4567" {...register('ownerAlertPhone')} />}
            </Field>
            <Field label="Give back to AI after (hours)" hint="If staff stop replying." error={errors.handoffAutoReleaseHours?.message}>
              {(a) => <Input {...a} type="number" inputMode="numeric" min={1} max={168} {...register('handoffAutoReleaseHours', { valueAsNumber: true })} />}
            </Field>
          </div>
          <Field label="Cancellation policy (shown to customers)" error={errors.cancellationPolicyText?.message}>
            {(a) => <Textarea {...a} rows={3} {...register('cancellationPolicyText')} />}
          </Field>
          <FormError>{error}</FormError>
          <Saved show={saved} />
          {can && (
            <Button type="submit" className="self-start">
              {isSubmitting ? 'Saving…' : 'Save changes'}
            </Button>
          )}
        </fieldset>
      </form>
    </Card>
  );
}

// ── Reminders and queue ──

const rulesForm = z.object({
  bookingLeadTimeMin: num('Enter minutes').min(0).max(10_080),
  noShowAfterMin: num('Enter minutes').min(0).max(1_440),
  queueEnabled: z.boolean(),
  queueDailyCap: num('Enter a number').min(1).max(1000),
  queueAlmostTurnAhead: num('Enter a number').min(1).max(20),
  queueNoShowGraceMin: num('Enter minutes').min(1).max(60),
  sameHours: z.boolean(),
});

function ReminderAndQueue({ t }: { t: T }) {
  const qc = useQueryClient();
  const can = useCan();
  const save = useSaveTenant();
  const hotel = t.vertical === 'hotel';
  const s = t.settings!;
  const [queueHours, setQueueHours] = useState<WeeklyHours>(Object.keys(s.queueHours ?? {}).length ? s.queueHours : s.businessHours);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const {
    register,
    handleSubmit,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof rulesForm>>({
    resolver: formResolver(rulesForm),
    defaultValues: {
      bookingLeadTimeMin: s.bookingLeadTimeMin,
      noShowAfterMin: s.noShowAfterMin,
      queueEnabled: s.queueEnabled,
      queueDailyCap: s.queueDailyCap,
      queueAlmostTurnAhead: s.queueAlmostTurnAhead,
      queueNoShowGraceMin: s.queueNoShowGraceMin,
      sameHours: !Object.keys(s.queueHours ?? {}).length,
    },
  });
  const same = watch('sameHours');
  const enabled = watch('queueEnabled');
  const editable = can('manageCatalog');

  const submit = handleSubmit(async (v) => {
    setError(undefined);
    setSaved(false);
    if (!hotel && !v.sameHours) {
      const p = hoursProblem(queueHours);
      if (p) return setError(p);
    }
    try {
      await save({ settings: { bookingLeadTimeMin: v.bookingLeadTimeMin, ...(hotel ? {} : { noShowAfterMin: v.noShowAfterMin }) } });
      if (!hotel) {
        await api('/admin/queue/settings', {
          method: 'PATCH',
          body: queueSettingsSchema.parse({
            queueEnabled: v.queueEnabled,
            queueDailyCap: v.queueDailyCap,
            queueAlmostTurnAhead: v.queueAlmostTurnAhead,
            queueNoShowGraceMin: v.queueNoShowGraceMin,
            queueHours: v.sameHours ? {} : queueHours,
          }),
        });
        await Promise.all([qc.invalidateQueries({ queryKey: ['tenant'] }), qc.invalidateQueries({ queryKey: ['queue'] })]);
      }
      setSaved(true);
    } catch (e) {
      setError(errorMessage(e));
    }
  });

  return (
    <form onSubmit={submit} noValidate className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-2">
      <Card>
        <CardTitle className="mb-4">Bookings and reminders</CardTitle>
        <fieldset disabled={!editable || isSubmitting} className="flex flex-col gap-4">
          <Field label="Shortest notice for a booking (minutes)" hint="60 means customers can’t book a time less than an hour away." error={errors.bookingLeadTimeMin?.message}>
            {(a) => <Input {...a} type="number" inputMode="numeric" min={0} className="max-w-40" {...register('bookingLeadTimeMin', { valueAsNumber: true })} />}
          </Field>
          {!hotel && (
            <Field label="Allow no-show after (minutes)" hint="Staff can mark a no-show this long after the start time." error={errors.noShowAfterMin?.message}>
              {(a) => <Input {...a} type="number" inputMode="numeric" min={0} className="max-w-40" {...register('noShowAfterMin', { valueAsNumber: true })} />}
            </Field>
          )}
          <p className="text-sm text-ink-soft">
            Customers get a confirmation when they book and a reminder before their visit, on WhatsApp or by SMS. They can reply STOP to turn reminders off.
          </p>
        </fieldset>
      </Card>
      {!hotel && (
        <Card>
          <CardTitle className="mb-4">Walk-in queue</CardTitle>
          <fieldset disabled={!editable || isSubmitting} className="flex flex-col gap-4">
            <Checkbox label="Take walk-ins through the queue" hint="Customers join from your page or on WhatsApp." {...register('queueEnabled')} />
            {enabled && (
              <>
                <div className="grid grid-cols-3 items-end gap-3">
                  <Field label="Most a day" error={errors.queueDailyCap?.message}>
                    {(a) => <Input {...a} type="number" inputMode="numeric" min={1} {...register('queueDailyCap', { valueAsNumber: true })} />}
                  </Field>
                  <Field label="Warn when this many ahead" error={errors.queueAlmostTurnAhead?.message}>
                    {(a) => <Input {...a} type="number" inputMode="numeric" min={1} {...register('queueAlmostTurnAhead', { valueAsNumber: true })} />}
                  </Field>
                  <Field label="Wait after calling (min)" error={errors.queueNoShowGraceMin?.message}>
                    {(a) => <Input {...a} type="number" inputMode="numeric" min={1} {...register('queueNoShowGraceMin', { valueAsNumber: true })} />}
                  </Field>
                </div>
                <Checkbox label="Queue open during opening hours" hint="Untick to set different hours for walk-ins." {...register('sameHours')} />
                {!same && <HoursEditor value={queueHours} onChange={setQueueHours} />}
              </>
            )}
          </fieldset>
        </Card>
      )}
      <div className="flex flex-col gap-3 xl:col-span-2">
        <FormError>{error}</FormError>
        <Saved show={saved} />
        {editable && (
          <Button type="submit" className="self-start" disabled={isSubmitting}>
            {isSubmitting ? 'Saving…' : 'Save changes'}
          </Button>
        )}
      </div>
    </form>
  );
}

// ── Plan and usage ──

function PlanUsage({ t }: { t: T }) {
  const can = useCan()('viewReports');
  const today = isoDay(new Date(), t.timezone);
  const monthStart = `${today.slice(0, 7)}-01`;
  const month = useQuery({
    queryKey: ['reports', monthStart, today],
    queryFn: () => api<ReportSummary>(`/admin/reports/summary?from=${monthStart}&to=${today}`),
    enabled: can,
  });
  const m = month.data;
  const sent = m ? Object.values(m.messagesOut).reduce((a, b) => a + b, 0) : 0;
  const monthName = new Intl.DateTimeFormat('en-GB', { month: 'long', timeZone: t.timezone }).format(new Date());

  return (
    <div className="flex flex-col gap-6">
      <Card className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <span className="text-sm font-semibold text-ink-soft">Your plan</span>
          <span className="font-heading text-display font-semibold text-green uppercase">{t.plan}</span>
        </div>
        <p className="max-w-md text-base text-ink-soft">To change plan or raise a limit, contact P3 Hub Consulting. Payments are handled with P3 Hub directly.</p>
      </Card>
      {can ? (
        <section aria-labelledby="usage-title" className="flex flex-col gap-3">
          <CardTitle id="usage-title">Usage in {monthName}</CardTitle>
          {month.isPending ? (
            <Loading />
          ) : month.isError ? (
            <ErrorState error={month.error} retry={() => void month.refetch()} />
          ) : (
            <div className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-4">
              <StatTile label="Chats" value={m!.conversations.total} note={`${m!.conversations.handedToHuman} passed to staff`} />
              <StatTile label="AI replies" value={m!.messagesOut.ai ?? 0} />
              <StatTile label="Messages sent" value={sent} note="AI, staff and reminders" />
              <StatTile label="Bookings" value={m!.bookings.total} />
            </div>
          )}
        </section>
      ) : (
        <p className="text-base text-ink-soft">Ask the owner or a manager to see usage.</p>
      )}
    </div>
  );
}
