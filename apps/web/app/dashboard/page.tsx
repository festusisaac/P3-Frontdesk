'use client';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, CalendarDays, MessageCircle } from 'lucide-react';
import Link from 'next/link';
import { PageHeader, Slant } from '@/components/brand';
import { ButtonLink } from '@/components/ui/button';
import { Card, CardHeader, StatTile } from '@/components/ui/card';
import { BookingChip } from '@/components/ui/chip';
import { Empty, ErrorState, Skeleton } from '@/components/ui/states';
import { api } from '@/lib/api';
import { useAuth, useCan } from '@/lib/auth';
import { addDays, ago, dayLabel, greeting, handoffLabel, isoDay, longDate, naira, nights, phone, shortDate, time } from '@/lib/format';
import { useTenant } from '@/lib/queries';
import type { Booking, Conversation, Page, ReportSummary, TemplateStatus } from '@/lib/types';

interface Board {
  columns: { waiting: { wait: { text: string } }[] };
  open: { open: boolean; reason: string | null };
}

function ScheduleRow({ b, tz, showDay }: { b: Booking; tz: string; showDay?: boolean }) {
  const stay = !!b.checkInDate;
  const when = stay ? 'Check-in' : time(b.startsAt!, tz);
  const what = stay
    ? `${b.resource.name} · ${nights(b.checkInDate!, b.checkOutDate!)} night${nights(b.checkInDate!, b.checkOutDate!) === 1 ? '' : 's'}`
    : `${b.service?.name ?? 'Booking'} · ${naira(b.totalKobo)}`;
  return (
    <li className="grid grid-cols-[64px_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 border-t border-line-soft py-3 sm:grid-cols-[72px_minmax(0,1fr)_120px_110px]">
      <span className="flex flex-col text-base font-semibold">
        {when}
        {showDay && <span className="text-sm font-normal text-ink-soft">{dayLabel(b.startsAt ?? b.checkInDate!, tz)}</span>}
      </span>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-base font-semibold">{b.customer.name ?? phone(b.customer.phoneE164)}</span>
        <span className="truncate text-sm text-ink-soft">{what}</span>
      </span>
      <span className="hidden truncate text-base text-ink-soft sm:block">{stay ? `${b.guests ?? 1} guest${(b.guests ?? 1) === 1 ? '' : 's'}` : b.resource.name}</span>
      <span className="justify-self-start">
        <BookingChip status={b.status} />
      </span>
    </li>
  );
}

function Schedule({ tz, enabled }: { tz: string; enabled: boolean }) {
  const today = isoDay(new Date(), tz);
  const q = useQuery({
    queryKey: ['bookings', 'home', today],
    queryFn: () => api<Booking[]>(`/admin/bookings?from=${today}&to=${addDays(today, 7)}`),
    enabled,
  });
  if (!enabled) return null;
  const all = (q.data ?? []).filter((b) => b.status !== 'CANCELLED');
  const isToday = (b: Booking) => (b.startsAt ? isoDay(new Date(b.startsAt), tz) === today : b.checkInDate?.slice(0, 10) === today);
  const todays = all.filter(isToday);
  const upcoming = all.filter((b) => !isToday(b)).slice(0, 6);
  return (
    <Card className="min-w-0 flex-[3_1_520px]">
      <CardHeader
        title="Today’s schedule"
        action={
          <Link href="/dashboard/calendar" className="flex min-h-11 items-center text-base font-semibold text-deep">
            Full calendar
          </Link>
        }
      />
      {q.isLoading ? (
        <Skeleton rows={5} />
      ) : q.error ? (
        <ErrorState error={q.error} retry={() => q.refetch()} />
      ) : todays.length ? (
        <ul>
          {todays.map((b) => (
            <ScheduleRow key={b.id} b={b} tz={tz} />
          ))}
        </ul>
      ) : (
        <>
          <Empty icon={CalendarDays} title="No bookings today" className="py-4">
            {upcoming.length ? 'Here’s what’s coming up next.' : 'New bookings from WhatsApp and your booking page will show here.'}
          </Empty>
          {upcoming.length > 0 && (
            <ul>
              {upcoming.map((b) => (
                <ScheduleRow key={b.id} b={b} tz={tz} showDay />
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}

function NeedsYou() {
  const q = useQuery({
    queryKey: ['conversations', 'needs-you'],
    queryFn: () => api<Page<Conversation>>('/admin/conversations?mode=HUMAN&status=open&limit=4'),
  });
  return (
    <Card>
      <CardHeader title="Needs you" />
      {q.isLoading ? (
        <Skeleton rows={3} />
      ) : q.error ? (
        <ErrorState error={q.error} retry={() => q.refetch()} />
      ) : !q.data?.items.length ? (
        <Empty icon={MessageCircle} title="Nothing needs you" className="py-2">
          Your AI is handling every chat right now.
        </Empty>
      ) : (
        <ul>
          {q.data.items.map((c) => (
            <li key={c.id}>
              <Link
                href={`/dashboard/inbox?c=${c.id}`}
                className="flex min-h-11 flex-col gap-1 border-t border-line-soft py-3 text-ink no-underline hover:bg-page/60"
              >
                <span className="flex justify-between gap-3">
                  <span className="truncate text-base font-semibold">{c.customer.name ?? phone(c.customer.phoneE164)}</span>
                  <span className="shrink-0 text-sm text-ink-soft">{ago(c.handoffAt ?? c.lastMessageAt ?? new Date())}</span>
                </span>
                <span className="text-sm text-ink-soft">{handoffLabel(c.handoffReason)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function WhatsAppCard({ monthMessages }: { monthMessages?: number }) {
  const can = useCan();
  const tenant = useTenant();
  const templates = useQuery({
    queryKey: ['templates'],
    queryFn: () => api<TemplateStatus>('/admin/integrations/whatsapp/templates'),
    enabled: can('manageIntegrations') && !!tenant.data?.integrations.whatsappConnected,
  });
  const i = tenant.data?.integrations;
  const t = templates.data;
  const waiting = t ? t.templates.filter((x) => x.status === 'PENDING' || x.status === 'IN_APPEAL').length : 0;
  return (
    <section className="on-dark flex flex-col gap-3.5 rounded-[var(--radius-card)] bg-ink p-6 text-white">
      <div className="flex items-center gap-2.5">
        <Slant className="h-2.5 w-7" />
        <h2 className="font-heading text-base font-semibold tracking-[0.04em] uppercase">WhatsApp</h2>
      </div>
      {!i ? (
        <span className="text-base text-night-ink">Checking…</span>
      ) : i.whatsappConnected ? (
        <>
          <span className="text-base">Connected · {phone(i.waDisplayPhone) || 'your business number'}</span>
          {t && (
            <span className="text-base text-leaf">
              {t.approved} of {t.required} reminder templates approved
              {waiting ? ` · ${waiting} waiting for Meta` : ''}
            </span>
          )}
          {monthMessages !== undefined && (
            <span className="text-sm text-night-ink">{monthMessages.toLocaleString('en-GB')} messages sent this month</span>
          )}
          {can('manageIntegrations') && (
            <Link href="/dashboard/settings" className="flex min-h-11 items-center gap-1.5 self-start text-base font-semibold text-leaf">
              WhatsApp settings <ArrowRight className="size-4" strokeWidth={2} aria-hidden />
            </Link>
          )}
        </>
      ) : (
        <>
          <span className="text-base">Not connected yet</span>
          <span className="text-sm text-night-ink">P3 Hub connects your business number. Until then, customers can book on your booking page.</span>
        </>
      )}
    </section>
  );
}

export default function HomePage() {
  const { session } = useAuth();
  const can = useCan();
  const tenant = useTenant();
  const tz = tenant.data?.timezone ?? 'Africa/Lagos';
  const hotel = session?.tenant?.vertical === 'hotel';
  const today = isoDay(new Date(), tz);
  const weekAgo = addDays(today, -6);
  const monthStart = `${today.slice(0, 8)}01`;

  const bookings = useQuery({
    queryKey: ['bookings', 'today', today],
    queryFn: () => api<Booking[]>(`/admin/bookings?from=${today}&to=${today}`),
    enabled: can('manageBookings'),
  });
  const queue = useQuery({ queryKey: ['queue', 'board'], queryFn: () => api<Board>('/admin/queue'), enabled: !hotel });
  const chats = useQuery({
    queryKey: ['conversations', 'counts'],
    queryFn: () => api<{ counts: Record<string, number> }>('/admin/conversations?status=open&limit=1'),
  });
  const week = useQuery({
    queryKey: ['reports', weekAgo, today],
    queryFn: () => api<ReportSummary>(`/admin/reports/summary?from=${weekAgo}&to=${today}`),
    enabled: can('viewReports'),
  });
  const month = useQuery({
    queryKey: ['reports', monthStart, today],
    queryFn: () => api<ReportSummary>(`/admin/reports/summary?from=${monthStart}&to=${today}`),
    enabled: can('viewReports'),
  });

  const todays = (bookings.data ?? []).filter((b) => b.status !== 'CANCELLED');
  const done = todays.filter((b) => b.status === 'COMPLETED' || b.status === 'NO_SHOW').length;
  const waiting = queue.data?.columns.waiting ?? [];
  const conv = week.data?.conversations;
  const aiShare = conv && conv.total ? Math.round((conv.handledByAiOnly / conv.total) * 100) : null;
  const firstName = session?.user.name?.split(' ')[0];
  const onboarding = tenant.data?.status === 'onboarding';
  const dash = <span aria-label="Loading">—</span>;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        overline={longDate(new Date(), tz)}
        title={`${greeting()}${firstName ? `, ${firstName}` : ''}`}
        actions={
          <>
            {!hotel && (
              <ButtonLink href="/dashboard/queue?add=1" variant="outline">
                Add walk-in
              </ButtonLink>
            )}
            {can('manageBookings') && <ButtonLink href="/dashboard/calendar?new=1">New booking</ButtonLink>}
          </>
        }
      />

      {onboarding && (
        <Card className="flex flex-wrap items-center justify-between gap-4 border-leaf-line bg-leaf">
          <div className="flex flex-col gap-1 text-deep">
            <span className="text-base font-semibold">Finish setting up your front desk</span>
            <span className="text-base">Add your hours, services and common questions so your AI can start answering.</span>
          </div>
          <ButtonLink href="/dashboard/onboarding">Continue setup</ButtonLink>
        </Card>
      )}

      <section aria-label="Today at a glance" className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-4">
        {can('manageBookings') && (
          <StatTile
            label={hotel ? 'Arrivals and stays today' : 'Bookings today'}
            value={bookings.isLoading ? dash : todays.length}
            note={bookings.data ? (todays.length ? `${done} done · ${todays.length - done} still to come` : 'Nothing booked yet') : undefined}
          />
        )}
        {!hotel && (
          <StatTile
            label="Waiting in the queue"
            value={queue.isLoading ? dash : waiting.length}
            note={queue.data ? (!queue.data.open.open ? 'Queue is closed' : waiting.length ? `Last in line: ${waiting[waiting.length - 1]!.wait.text}` : 'Nobody waiting') : undefined}
          />
        )}
        <StatTile
          tone="leaf"
          label="Chats waiting for you"
          value={chats.isLoading ? dash : (chats.data?.counts.HUMAN ?? 0)}
          note={
            <Link href="/dashboard/inbox?mode=HUMAN" className="font-semibold text-deep">
              Open inbox
            </Link>
          }
        />
        {can('viewReports') && (
          <StatTile
            label="Chats the AI handled"
            value={week.isLoading ? dash : aiShare === null ? '—' : `${aiShare}%`}
            note={conv ? (conv.total ? `Last 7 days · ${conv.handledByAiOnly} of ${conv.total}` : 'No chats in the last 7 days') : undefined}
          />
        )}
      </section>

      <div className="flex flex-wrap items-start gap-6">
        <Schedule tz={tz} enabled={can('manageBookings')} />
        <div className="flex min-w-0 flex-[2_1_340px] flex-col gap-6">
          <NeedsYou />
          <WhatsAppCard monthMessages={month.data ? Object.values(month.data.messagesOut).reduce((a, b) => a + b, 0) : undefined} />
        </div>
      </div>
      {bookings.error && <ErrorState error={bookings.error} retry={() => bookings.refetch()} />}
      <p className="sr-only">Figures updated {shortDate(new Date(), tz)}</p>
    </div>
  );
}
