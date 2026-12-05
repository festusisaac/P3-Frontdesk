'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { useParams, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { RtEvent } from '@p3/shared';
import { Button, ButtonLink } from '@/components/ui/button';
import { Dialog, DialogActions } from '@/components/ui/dialog';
import { FormError } from '@/components/ui/field';
import { Loading } from '@/components/ui/states';
import { ApiError, errorMessage } from '@/lib/api';
import { pub, useBusiness, type TicketStatus } from '@/lib/portal';
import { connectTicketSocket } from '@/lib/socket';
import { cn } from '@/lib/utils';

export default function TicketPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Ticket />
    </Suspense>
  );
}

function Ticket() {
  const { tenantSlug: slug, ticketId } = useParams<{ tenantSlug: string; ticketId: string }>();
  const token = useSearchParams().get('t') ?? '';
  const biz = useBusiness(slug);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState<string>();
  const t = useQuery({
    queryKey: ['public', slug, 'ticket', ticketId, token],
    queryFn: () => pub<TicketStatus>(slug, `/queue/${ticketId}?t=${encodeURIComponent(token)}`),
    enabled: !!token,
    retry: false,
    // The socket pushes changes; polling is the fallback if it drops.
    refetchInterval: 30_000,
  });

  // Live updates: the server tells this ticket's room whenever the queue moves.
  useEffect(() => {
    if (!token) return;
    const socket = connectTicketSocket(ticketId, token);
    socket.on(RtEvent.queueUpdated, () => void t.refetch());
    return () => {
      socket.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticketId, token]);

  const leave = useMutation({
    mutationFn: () => pub(slug, `/queue/${ticketId}?t=${encodeURIComponent(token)}`, { method: 'DELETE' }),
    onSuccess: () => {
      setLeaving(false);
      void t.refetch();
    },
    onError: (e) => {
      setLeaving(false);
      setError(errorMessage(e));
    },
  });

  if (!token || t.isError) {
    const gone = !token || (t.error instanceof ApiError && t.error.status === 404);
    return (
      <div className="flex flex-col gap-3 py-6">
        <h1 className="font-heading text-display font-bold uppercase">{gone ? 'Ticket not found' : 'Something went wrong'}</h1>
        <p className="text-base text-ink-soft">{gone ? 'Open the full link we sent you on WhatsApp.' : errorMessage(t.error)}</p>
        <ButtonLink href={`/b/${slug}/queue`} variant="secondary" className="self-start">
          Join the queue
        </ButtonLink>
      </div>
    );
  }
  if (t.isPending) return <Loading />;
  const s = t.data;
  const tz = biz.data?.timezone;
  const at = (iso: string) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz }).format(new Date(iso));
  const almost = s.status === 'WAITING' && s.peopleAhead <= 2;
  const finished = ['DONE', 'NO_SHOW', 'CANCELLED'].includes(s.status);

  const headline =
    s.status === 'WAITING'
      ? s.peopleAhead === 0
        ? 'You’re next'
        : `${s.peopleAhead} ${s.peopleAhead === 1 ? 'person' : 'people'} ahead`
      : s.status === 'CALLED'
        ? 'It’s your turn'
        : s.status === 'SERVING'
          ? 'You’re being served'
          : s.status === 'DONE'
            ? 'All done. Thank you!'
            : s.status === 'NO_SHOW'
              ? 'We missed you'
              : 'You left the queue';
  const detail =
    s.status === 'WAITING'
      ? s.peopleAhead === 0
        ? 'Start heading back now.'
        : `About ${s.wait.text}.${almost ? ' Start heading back.' : ''}`
      : s.status === 'CALLED'
        ? 'Please come to the front desk now.'
        : s.status === 'NO_SHOW'
          ? 'Your ticket was skipped because you weren’t there when called. You can join again.'
          : s.status === 'CANCELLED'
            ? 'You can join again any time the queue is open.'
            : '';

  const steps = [
    { label: `Joined at ${at(s.joinedAt)}`, done: true },
    { label: almost || s.status !== 'WAITING' ? 'Almost your turn: we’ve messaged you' : 'Almost your turn: we’ll message you', done: almost || s.status !== 'WAITING' },
    { label: s.calledAt ? `Called to the front desk at ${at(s.calledAt)}` : 'Called to the front desk', done: !!s.calledAt },
  ];

  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm font-semibold text-ink-soft">{biz.data?.name ?? ''} · your ticket</p>
      <div className={cn('flex flex-col items-center gap-1 rounded-[var(--radius-card)] px-4 py-6 text-center', s.status === 'CALLED' ? 'on-dark bg-ink text-white' : 'border border-line bg-card')}>
        <span className="font-heading text-[clamp(72px,24vw,112px)] leading-none font-bold" aria-label={`Ticket ${s.ticketNo}`}>
          {s.ticketNo}
        </span>
        <span className={cn('text-base', s.status === 'CALLED' ? 'text-night-ink' : 'text-ink-soft')}>{s.service?.name ?? 'Any service'}</span>
      </div>
      <section aria-live="polite" className={cn('flex flex-col gap-1 rounded-[var(--radius-card)] p-4', finished ? 'bg-stone' : 'border border-leaf-line bg-leaf text-deep')}>
        <span className="text-sm font-semibold tracking-[0.06em] uppercase">{finished ? 'Status' : 'Status · live'}</span>
        <span className="font-heading text-display leading-tight font-bold uppercase">{headline}</span>
        {detail && <span className="text-base text-ink">{detail}</span>}
      </section>
      {!finished && (
        <ol className="flex flex-col gap-3">
          {steps.map((st) => (
            <li key={st.label} className="flex items-center gap-3">
              <span className={cn('flex size-6 shrink-0 items-center justify-center rounded-full', st.done ? 'bg-green text-white' : 'border-2 border-field')}>
                {st.done && <Check className="size-4" strokeWidth={2} aria-hidden />}
              </span>
              <span className={st.done ? 'font-medium' : 'text-ink-soft'}>{st.label}</span>
            </li>
          ))}
        </ol>
      )}
      <p className="text-sm text-ink-soft">This page updates by itself. If you’re not back soon after being called, your ticket may be skipped.</p>
      <FormError>{error}</FormError>
      {s.status === 'WAITING' && (
        <Button variant="destructive-outline" size="lg" block onClick={() => setLeaving(true)}>
          Leave the queue
        </Button>
      )}
      {(s.status === 'NO_SHOW' || s.status === 'CANCELLED') && (
        <ButtonLink href={`/b/${slug}/queue`} size="lg" block>
          Join again
        </ButtonLink>
      )}
      <Dialog open={leaving} onClose={() => setLeaving(false)} title="Leave the queue?" description="You’ll lose your place. You can join again later.">
        <DialogActions>
          <Button variant="secondary" onClick={() => setLeaving(false)}>
            Stay in the queue
          </Button>
          <Button variant="destructive" disabled={leave.isPending} onClick={() => leave.mutate()}>
            {leave.isPending ? 'Leaving…' : 'Leave'}
          </Button>
        </DialogActions>
      </Dialog>
    </div>
  );
}
