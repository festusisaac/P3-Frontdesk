'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { MonitorPlay, Pause, Play, Users } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { adminJoinQueueSchema } from '@p3/shared';
import { ButtonLink, Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { Field, FormError, Input, Select } from '@/components/ui/field';
import { Empty, ErrorState, Loading } from '@/components/ui/states';
import { api, ApiError, errorMessage } from '@/lib/api';
import { phone, toE164 } from '@/lib/format';
import { useServices } from '@/lib/queries';
import { minutesBetween, useQueueBoard, type Ticket } from '@/lib/queue';
import { formResolver } from '@/lib/zod-messages';
import { cn } from '@/lib/utils';

type Action = 'call' | 'serve' | 'done' | 'no-show' | 'cancel' | 'requeue';

function queueError(e: unknown) {
  if (e instanceof ApiError) {
    if (e.code === 'QUEUE_EMPTY') return 'Nobody is waiting.';
    if (e.code === 'ALREADY_IN_QUEUE') return `${e.message}`;
    if (e.code === 'QUEUE_FULL') return 'Today’s queue is full.';
  }
  return errorMessage(e);
}

function TicketCard({ t, onAction, busy }: { t: Ticket; onAction: (id: string, a: Action) => void; busy: boolean }) {
  const tone = t.status === 'SERVING' ? 'bg-leaf text-deep' : t.status === 'CALLED' ? 'on-dark bg-ink text-white' : 'bg-page text-ink';
  const since =
    t.status === 'WAITING'
      ? `waited ${minutesBetween(t.joinedAt)} min`
      : t.status === 'CALLED'
        ? `called ${minutesBetween(t.calledAt ?? t.joinedAt)} min ago`
        : `${minutesBetween(t.servedAt ?? t.calledAt ?? t.joinedAt)} min in`;
  const [main, alt]: [{ a: Action; label: string }, { a: Action; label: string; danger?: boolean }] =
    t.status === 'WAITING'
      ? [{ a: 'call', label: 'Call' }, { a: 'cancel', label: 'Cancel' }]
      : t.status === 'CALLED'
        ? [{ a: 'serve', label: 'Start' }, { a: 'no-show', label: 'No-show', danger: true }]
        : [{ a: 'done', label: 'Done' }, { a: 'requeue', label: 'Requeue' }];
  return (
    <li className={cn('flex flex-col gap-1 rounded-[10px] p-3.5', tone)}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-heading text-display leading-none font-bold">{t.ticketNo}</span>
        <span className="text-sm font-semibold">{since}</span>
      </div>
      <span className="text-base font-semibold">{t.customer.name ?? phone(t.customer.phoneE164)}</span>
      <span className="text-sm">
        {t.service?.name ?? 'Any service'}
        {t.requeued ? ' · requeued' : ''}
        {t.status === 'WAITING' && t.wait ? ` · ${t.wait.text}` : ''}
      </span>
      <div className="mt-1 flex gap-2">
        <Button className="flex-1" disabled={busy} onClick={() => onAction(t.id, main.a)} aria-label={`${main.label} ${t.ticketNo}`}>
          {main.label}
        </Button>
        <Button
          variant={alt.danger ? 'destructive-outline' : 'outline'}
          className={cn(t.status === 'CALLED' && !alt.danger && 'border-white text-white', t.status === 'CALLED' && alt.danger && 'border-[#F4B8AC] bg-transparent text-[#F4B8AC] hover:bg-white/10')}
          disabled={busy}
          onClick={() => onAction(t.id, alt.a)}
          aria-label={`${alt.label} ${t.ticketNo}`}
        >
          {alt.label}
        </Button>
      </div>
    </li>
  );
}

const walkInForm = z.object({ name: adminJoinQueueSchema.shape.name, phone: adminJoinQueueSchema.shape.phone, serviceId: z.string() });

function WalkIn({ focus }: { focus: boolean }) {
  const qc = useQueryClient();
  const services = useServices();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    reset,
    setFocus,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof walkInForm>>({ resolver: formResolver(walkInForm), defaultValues: { serviceId: '' } });
  useEffect(() => {
    if (focus) setFocus('name');
  }, [focus, setFocus]);
  const submit = handleSubmit(async (v) => {
    setError(null);
    setDone(null);
    try {
      const r = await api<{ ticket?: { ticketNo: string } }>('/admin/queue', {
        method: 'POST',
        body: adminJoinQueueSchema.parse({ name: v.name, phone: v.phone, serviceId: v.serviceId || undefined }),
      });
      setDone(r.ticket?.ticketNo ? `Ticket ${r.ticket.ticketNo} for ${v.name}. They’ll get updates on WhatsApp or SMS.` : `${v.name} is in the queue.`);
      reset({ name: '', phone: '', serviceId: '' });
      await qc.invalidateQueries({ queryKey: ['queue'] });
    } catch (e) {
      setError(queueError(e));
    }
  });
  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-line bg-card p-5">
      <CardTitle>Add walk-in</CardTitle>
      <FormError>{error}</FormError>
      {done && (
        <p role="status" className="rounded-[var(--radius-control)] bg-leaf px-3.5 py-3 text-sm font-medium text-deep">
          {done}
        </p>
      )}
      <Field label="Name" error={errors.name?.message}>
        {(a) => <Input {...a} placeholder="e.g. Bola" autoComplete="off" {...register('name')} />}
      </Field>
      <Field label="Phone (for alerts)" error={errors.phone?.message}>
        {(a) => <Input {...a} type="tel" placeholder="080…" autoComplete="off" {...register('phone', { setValueAs: toE164 })} />}
      </Field>
      <Field label="Service">
        {(a) => (
          <Select {...a} {...register('serviceId')}>
            <option value="">Any service</option>
            {(services.data ?? []).filter((s) => s.isActive).map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        )}
      </Field>
      <Button type="submit" disabled={isSubmitting}>
        {isSubmitting ? 'Adding…' : 'Give ticket'}
      </Button>
    </form>
  );
}

function Board() {
  const params = useSearchParams();
  const qc = useQueryClient();
  const board = useQueueBoard();
  const [error, setError] = useState<string | null>(null);
  const invalidate = () => qc.invalidateQueries({ queryKey: ['queue'] });
  const act = useMutation({
    mutationFn: ({ id, a }: { id: string; a: Action }) => api(`/admin/queue/${id}/${a}`, { method: 'POST' }),
    onMutate: () => setError(null),
    onError: (e) => setError(queueError(e)),
    onSettled: invalidate,
  });
  const callNext = useMutation({
    mutationFn: () => api('/admin/queue/call-next', { method: 'POST', body: {} }),
    onMutate: () => setError(null),
    onError: (e) => setError(queueError(e)),
    onSettled: invalidate,
  });
  const pause = useMutation({
    mutationFn: (queuePaused: boolean) => api('/admin/queue/settings', { method: 'PATCH', body: { queuePaused } }),
    onError: (e) => setError(queueError(e)),
    onSettled: invalidate,
  });

  if (board.isLoading) return <Loading />;
  if (board.error || !board.data) return <ErrorState error={board.error} retry={() => board.refetch()} />;
  const b = board.data;
  const { waiting, called, serving } = b.columns;
  const next = waiting[0];
  const served = b.finished.filter((t) => t.status === 'DONE');
  const noShows = b.finished.filter((t) => t.status === 'NO_SHOW').length;
  const waits = [...b.finished, ...called, ...serving].filter((t) => t.calledAt).map((t) => minutesBetween(t.joinedAt, t.calledAt!));
  const avgWait = waits.length ? Math.round(waits.reduce((x, y) => x + y, 0) / waits.length) : null;
  const status = !b.settings.queueEnabled
    ? 'The walk-in queue is turned off'
    : b.settings.queuePaused
      ? 'Paused: new people can’t join'
      : b.open.open
        ? 'Open'
        : (b.open.reason ?? 'Closed');
  const busy = act.isPending || callNext.isPending;

  const columns: { title: string; items: Ticket[]; empty: string }[] = [
    { title: 'Waiting', items: waiting, empty: 'Nobody is waiting.' },
    { title: 'Called', items: called, empty: 'Nobody has been called.' },
    { title: 'Serving', items: serving, empty: 'Nobody is being served.' },
  ];

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-col gap-1.5">
          <h1 className="font-heading text-display font-bold uppercase">LineSkip queue</h1>
          <span className="text-base text-stone-ink">
            {status} · {b.activeServers} on duty · {b.open.ticketsToday} of {b.open.cap} tickets used today
          </span>
        </div>
        <div className="flex flex-wrap gap-3">
          <ButtonLink href="/dashboard/queue/display" target="_blank" variant="outline">
            <MonitorPlay strokeWidth={2} aria-hidden />
            TV display
          </ButtonLink>
          {b.settings.queueEnabled && (
            <Button variant="outline" onClick={() => pause.mutate(!b.settings.queuePaused)} disabled={pause.isPending}>
              {b.settings.queuePaused ? <Play strokeWidth={2} aria-hidden /> : <Pause strokeWidth={2} aria-hidden />}
              {b.settings.queuePaused ? 'Resume queue' : 'Pause queue'}
            </Button>
          )}
          <Button size="lg" onClick={() => callNext.mutate()} disabled={!next || busy}>
            {next ? `Call next: ${next.ticketNo}` : 'Nobody waiting'}
          </Button>
        </div>
      </header>
      <FormError>{error}</FormError>
      <div className="flex flex-wrap items-start gap-5">
        {columns.map((col) => (
          <section key={col.title} aria-label={col.title} className="flex min-w-0 flex-[1_1_260px] flex-col gap-3 rounded-[var(--radius-card)] border border-line bg-card p-5">
            <div className="flex items-center justify-between">
              <CardTitle>{col.title}</CardTitle>
              <span className="text-sm font-semibold text-ink-soft">
                {col.items.length} {col.items.length === 1 ? 'person' : 'people'}
              </span>
            </div>
            {col.items.length ? (
              <ul className="flex flex-col gap-3">
                {col.items.map((t) => (
                  <TicketCard key={t.id} t={t} busy={busy} onAction={(id, a) => act.mutate({ id, a })} />
                ))}
              </ul>
            ) : (
              <p className="py-2 text-sm text-ink-soft">{col.empty}</p>
            )}
          </section>
        ))}
        <aside className="flex min-w-0 flex-[1_1_260px] flex-col gap-5">
          <WalkIn focus={params.get('add') === '1'} />
          <section className="on-dark flex flex-col gap-3 rounded-[var(--radius-card)] bg-ink p-5 text-white">
            <h2 className="font-heading text-base font-semibold tracking-[0.04em] uppercase">Today</h2>
            <dl className="grid grid-cols-2 gap-3">
              {[
                [avgWait === null ? '—' : `${avgWait} min`, 'Average wait'],
                [served.length, 'Served'],
                [noShows, 'No-shows'],
                [b.upcomingBookings.length, 'Bookings next 30 min'],
              ].map(([v, l]) => (
                <div key={l as string} className="flex flex-col-reverse gap-0.5">
                  <dt className="text-sm text-night-ink">{l}</dt>
                  <dd className="font-heading text-display font-semibold">{v}</dd>
                </div>
              ))}
            </dl>
          </section>
        </aside>
      </div>
      {!waiting.length && !called.length && !serving.length && (
        <Card>
          <Empty icon={Users} title="The queue is empty" className="py-2">
            Customers can join by asking on WhatsApp or from your booking page. You can also add a walk-in here.
          </Empty>
        </Card>
      )}
    </div>
  );
}

export default function QueuePage() {
  return (
    <Suspense fallback={<Loading />}>
      <Board />
    </Suspense>
  );
}
