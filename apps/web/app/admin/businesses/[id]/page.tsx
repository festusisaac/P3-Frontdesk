'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, LifeBuoy } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { platformSupportSessionSchema, platformSuspendSchema, platformTenantUpdateSchema } from '@p3/shared';
import { PageHeader } from '@/components/brand';
import { Meter } from '@/components/meter';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { Chip, TenantChip } from '@/components/ui/chip';
import { Dialog, DialogActions } from '@/components/ui/dialog';
import { Field, FormError, Select, Textarea } from '@/components/ui/field';
import { ErrorState, Loading } from '@/components/ui/states';
import { api, ApiError, errorMessage, type Session } from '@/lib/api';
import { supportLink, useAuth } from '@/lib/auth';
import { ago, naira, ROLE_LABEL, VERTICAL_LABEL } from '@/lib/format';
import { actionLabel, capText, count, usePlans, type AuditLog, type TenantDetail } from '@/lib/platform';
import { cn } from '@/lib/utils';

export default function BusinessDetail() {
  const { id } = useParams<{ id: string }>();
  const t = useQuery({ queryKey: ['platform', 'tenant', id], queryFn: () => api<TenantDetail>(`/platform/tenants/${id}`) });
  return (
    <div className="flex flex-col gap-6">
      <Link href="/admin/businesses" className="-ml-2 flex min-h-11 items-center gap-1.5 self-start rounded-[var(--radius-control)] px-2 text-sm font-semibold text-ink-soft hover:text-ink">
        <ArrowLeft className="size-[18px]" strokeWidth={2} aria-hidden /> Back to businesses
      </Link>
      {t.isPending ? (
        <Loading />
      ) : t.isError ? (
        <ErrorState error={t.error} retry={() => void t.refetch()} />
      ) : (
        <Detail t={t.data} />
      )}
    </div>
  );
}

function Detail({ t }: { t: TenantDetail }) {
  const qc = useQueryClient();
  const [support, setSupport] = useState(false);
  const [suspending, setSuspending] = useState(false);
  const [error, setError] = useState<string>();
  const owner = t.members.find((m) => m.role === 'owner');
  const refresh = () => qc.invalidateQueries({ queryKey: ['platform'] });

  const reactivate = useMutation({
    mutationFn: () => api(`/platform/tenants/${t.id}/reactivate`, { method: 'POST' }),
    onSuccess: refresh,
    onError: (e) => setError(errorMessage(e)),
  });
  const goLive = useMutation({
    mutationFn: () => api(`/platform/tenants/${t.id}`, { method: 'PATCH', body: platformTenantUpdateSchema.parse({ status: 'active' }) }),
    onSuccess: refresh,
    onError: (e) => setError(errorMessage(e)),
  });

  const meta = [
    VERTICAL_LABEL[t.vertical] ?? t.vertical,
    t.settings?.city,
    `/b/${t.slug}`,
    owner ? `owner ${owner.user.email}` : 'owner not joined yet',
    t.lastActivityAt ? `last active ${ago(t.lastActivityAt)}${ago(t.lastActivityAt) === 'just now' ? '' : ' ago'}` : null,
  ].filter(Boolean);

  return (
    <>
      <PageHeader
        title={t.name}
        description={meta.join(' · ')}
        actions={
          <>
            {t.status !== 'suspended' && (
              <Button variant="outline" onClick={() => setSupport(true)}>
                <LifeBuoy strokeWidth={2} aria-hidden /> Open support session
              </Button>
            )}
            {t.status === 'suspended' ? (
              <Button variant="secondary" disabled={reactivate.isPending} onClick={() => reactivate.mutate()}>
                {reactivate.isPending ? 'Reactivating…' : 'Reactivate'}
              </Button>
            ) : (
              <Button variant="destructive" onClick={() => setSuspending(true)}>
                Suspend
              </Button>
            )}
          </>
        }
      />
      <div className="flex flex-wrap items-center gap-3">
        <TenantChip status={t.status} />
        {t.status === 'suspended' && t.suspendedReason && <span className="text-base text-ink-soft">Reason: {t.suspendedReason}</span>}
      </div>
      <FormError>{error}</FormError>

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex flex-col gap-6">
          <UsageCard t={t} />
          <Activity tenantId={t.id} />
        </div>
        <div className="flex flex-col gap-6">
          <Card>
            <CardTitle className="mb-4">Ready to go live</CardTitle>
            <Checklist t={t} />
            {t.status === 'onboarding' && (
              <Button className="mt-4" disabled={goLive.isPending} onClick={() => goLive.mutate()}>
                {goLive.isPending ? 'Saving…' : 'Mark as live'}
              </Button>
            )}
          </Card>
          <Team t={t} />
          <Notes t={t} />
        </div>
      </div>

      <SupportDialog t={t} open={support} onClose={() => setSupport(false)} />
      <SuspendDialog t={t} open={suspending} onClose={() => setSuspending(false)} />
    </>
  );
}

function UsageCard({ t }: { t: TenantDetail }) {
  const qc = useQueryClient();
  const plans = usePlans();
  const [error, setError] = useState<string>();
  const change = useMutation({
    mutationFn: (plan: string) => api(`/platform/tenants/${t.id}`, { method: 'PATCH', body: platformTenantUpdateSchema.parse({ plan }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['platform'] }),
    onError: (e) => setError(errorMessage(e)),
  });
  const month = new Intl.DateTimeFormat('en-GB', { month: 'long', timeZone: 'UTC' }).format(new Date(`${t.usage.month}-15T12:00:00Z`));
  const seatsUsed = t.seats.used + t.seats.pendingInvites;

  return (
    <Card>
      <CardTitle className="mb-4">Usage · {month}</CardTitle>
      <Field label="Plan" className="mb-5 max-w-sm">
        {(a) => (
          <Select {...a} value={t.plan.code} disabled={change.isPending} onChange={(e) => change.mutate(e.target.value)}>
            {(plans.data ?? [{ ...t.plan, isActive: true }]).map((p) => (
              <option key={p.code} value={p.code} disabled={!p.isActive && p.code !== t.plan.code}>
                {p.name} · {naira(p.priceKobo)}/month
              </option>
            ))}
          </Select>
        )}
      </Field>
      <FormError>{error}</FormError>
      <div className="flex flex-col gap-4">
        <Meter label="WhatsApp messages" value={`${count(t.usage.whatsapp.total)} of ${capText(t.plan.waMessageCap)}`} pct={t.percent.whatsapp} />
        <Meter label="AI replies" value={`${count(t.usage.aiReplies)} of ${capText(t.plan.aiReplyCap)}`} pct={t.percent.ai} />
        <Meter
          label="Team seats"
          value={`${seatsUsed} of ${capText(t.seats.cap)}${t.seats.pendingInvites ? ` (${t.seats.pendingInvites} invited)` : ''}`}
          pct={t.seats.cap ? (seatsUsed / t.seats.cap) * 100 : null}
        />
      </div>
      <dl className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ['Chats', t.usage.conversations],
          ['Bookings', t.usage.bookings],
          ['Walk-ins', t.usage.queueTickets],
          ['SMS', t.usage.sms],
        ].map(([k, v]) => (
          <div key={k} className="rounded-[var(--radius-control)] bg-page px-3 py-2">
            <dt className="text-sm text-ink-soft">{k}</dt>
            <dd className="text-base font-semibold">{count(Number(v))}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 text-sm text-ink-soft">
        At 90% of WhatsApp messages, reminders switch to SMS. At 100% of AI replies, new chats go to staff. You and the owner are alerted at 80% and 100%.
      </p>
    </Card>
  );
}

function Checklist({ t }: { t: TenantDetail }) {
  const hotel = t.vertical === 'hotel';
  const items: [string, boolean][] = [
    ['WhatsApp connected', t.checklist.whatsappConnected ?? false],
    ['Reminder templates approved', t.checklist.templatesEnabled ?? false],
    ['Message billing attached', t.checklist.billingAttached ?? false],
    [hotel ? 'Room types and rates set' : 'Services and staff set', t.checklist.catalogReady ?? false],
    ['Knowledge base has answers', t.checklist.knowledgeBase ?? false],
    ['Owner has joined', t.checklist.ownerJoined ?? false],
    ['Owner alert phone set', t.checklist.ownerAlertPhone ?? false],
  ];
  return (
    <ul className="flex flex-col gap-3">
      {items.map(([label, ok]) => (
        <li key={label} className="flex items-center gap-3">
          <span className={cn('flex size-5 shrink-0 items-center justify-center rounded-full', ok ? 'bg-deep text-white' : 'border-2 border-ink-soft')}>
            {ok && <Check className="size-3.5" strokeWidth={2} aria-hidden />}
          </span>
          <span className={ok ? '' : 'font-bold'}>
            {label}
            <span className="sr-only">{ok ? ': done' : ': not done'}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function Activity({ tenantId }: { tenantId: string }) {
  const logs = useQuery({
    queryKey: ['platform', 'audit', tenantId],
    queryFn: () => api<{ items: AuditLog[] }>(`/platform/audit-logs?tenantId=${tenantId}&limit=8`),
  });
  const fmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Africa/Lagos' });
  return (
    <Card>
      <CardTitle className="mb-3">Recent activity</CardTitle>
      {logs.isPending ? (
        <Loading />
      ) : logs.isError ? (
        <ErrorState error={logs.error} retry={() => void logs.refetch()} />
      ) : !logs.data.items.length ? (
        <p className="text-base text-ink-soft">Nothing yet.</p>
      ) : (
        <ul className="flex flex-col">
          {logs.data.items.map((l) => (
            <li key={l.id} className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-4 gap-y-0.5 border-t border-line-soft py-2.5 first:border-t-0 sm:grid-cols-[110px_minmax(0,1fr)_auto]">
              <span className="text-sm text-ink-soft">{fmt.format(new Date(l.createdAt))}</span>
              <span className="font-medium">{actionLabel(l.action)}</span>
              <span className="col-start-2 text-sm text-ink-soft sm:col-start-3">{l.actorUser ? (l.actorUser.name ?? l.actorUser.email) : 'System or customer'}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Team({ t }: { t: TenantDetail }) {
  return (
    <Card>
      <CardTitle className="mb-3">Team</CardTitle>
      <ul className="flex flex-col">
        {t.members.map((m) => (
          <li key={m.id} className="flex items-center justify-between gap-3 border-t border-line-soft py-2.5 first:border-t-0">
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-semibold">{m.user.name ?? m.user.email}</span>
              <span className="truncate text-sm text-ink-soft">
                {m.user.email}
                {m.user.lastLoginAt ? ` · signed in ${ago(m.user.lastLoginAt)}${ago(m.user.lastLoginAt) === 'just now' ? '' : ' ago'}` : ' · never signed in'}
              </span>
            </span>
            {m.user.disabledAt ? <Chip tone="dark">Disabled</Chip> : <Chip tone="outline">{ROLE_LABEL[m.role] ?? m.role}</Chip>}
          </li>
        ))}
        {t.invites.map((i) => (
          <li key={i.id} className="flex items-center justify-between gap-3 border-t border-line-soft py-2.5">
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-semibold">{i.email}</span>
              <span className="text-sm text-ink-soft">Invited as {ROLE_LABEL[i.role]?.toLowerCase() ?? i.role} · not joined yet</span>
            </span>
            <Chip>Invited</Chip>
          </li>
        ))}
        {!t.members.length && !t.invites.length && <li className="text-base text-ink-soft">Nobody yet.</li>}
      </ul>
    </Card>
  );
}

function Notes({ t }: { t: TenantDetail }) {
  const qc = useQueryClient();
  const [notes, setNotes] = useState(t.internalNotes ?? '');
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string>();
  const save = useMutation({
    mutationFn: () => api(`/platform/tenants/${t.id}`, { method: 'PATCH', body: platformTenantUpdateSchema.parse({ internalNotes: notes.trim() || null }) }),
    onSuccess: async () => {
      setSaved(true);
      await qc.invalidateQueries({ queryKey: ['platform', 'tenant', t.id] });
    },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <Card>
      <CardTitle className="mb-3">Internal notes</CardTitle>
      <Field label="Only P3 Hub sees these">
        {(a) => (
          <Textarea
            {...a}
            rows={4}
            value={notes}
            onChange={(e) => {
              setNotes(e.target.value);
              setSaved(false);
            }}
          />
        )}
      </Field>
      <FormError>{error}</FormError>
      <div className="mt-3 flex items-center gap-3">
        <Button variant="secondary" disabled={save.isPending || notes === (t.internalNotes ?? '')} onClick={() => save.mutate()}>
          {save.isPending ? 'Saving…' : 'Save notes'}
        </Button>
        {saved && (
          <span role="status" className="text-sm font-medium text-deep">
            Saved.
          </span>
        )}
      </div>
    </Card>
  );
}

function SupportDialog({ t, open, onClose }: { t: TenantDetail; open: boolean; onClose: () => void }) {
  const { session } = useAuth();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string>();
  const start = useMutation({
    mutationFn: () =>
      api<{ accessToken: string; expiresAt: string; tenant: NonNullable<Session['tenant']> }>(`/platform/tenants/${t.id}/support-session`, {
        method: 'POST',
        body: platformSupportSessionSchema.parse({ reason }),
      }),
    onSuccess: (r) => {
      const s: Session = { accessToken: r.accessToken, user: session!.user, tenant: r.tenant, memberships: [], support: { expiresAt: r.expiresAt } };
      window.open(supportLink(s), '_blank', 'noopener');
      setReason('');
      onClose();
    },
    onError: (e) => setError(errorMessage(e)),
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Open a support session"
      description={`You’ll get owner access to ${t.name} for 60 minutes in a new tab. The reason and everything you change are recorded.`}
    >
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          setError(undefined);
          if (reason.trim().length < 3) return setError('Write why you need access, for example: Owner asked for help with services.');
          start.mutate();
        }}
      >
        <FormError>{error}</FormError>
        <Field label="Reason">{(a) => <Textarea {...a} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />}</Field>
        <DialogActions>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={start.isPending}>
            {start.isPending ? 'Opening…' : 'Open in a new tab'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

function SuspendDialog({ t, open, onClose }: { t: TenantDetail; open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string>();
  const suspend = useMutation({
    mutationFn: () => api(`/platform/tenants/${t.id}/suspend`, { method: 'POST', body: platformSuspendSchema.parse({ reason }) }),
    onSuccess: async () => {
      setReason('');
      onClose();
      await qc.invalidateQueries({ queryKey: ['platform'] });
    },
    onError: (e) => setError(e instanceof ApiError && e.code === 'CONFLICT' ? 'This business is already suspended.' : errorMessage(e)),
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Suspend ${t.name}?`}
      description="Their staff are signed out at once, the AI stops replying, and their booking page goes offline. You can reactivate them later."
    >
      <form
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          setError(undefined);
          if (reason.trim().length < 3) return setError('Write the reason, for example: Unpaid since October.');
          suspend.mutate();
        }}
      >
        <FormError>{error}</FormError>
        <Field label="Reason (kept on record)">{(a) => <Textarea {...a} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />}</Field>
        <DialogActions>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="destructive" disabled={suspend.isPending}>
            {suspend.isPending ? 'Suspending…' : 'Suspend business'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
