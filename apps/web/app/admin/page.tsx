'use client';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { PageHeader } from '@/components/brand';
import { Meter } from '@/components/meter';
import { OnboardDialog } from '@/components/onboard-dialog';
import { Button } from '@/components/ui/button';
import { Card, CardTitle, StatTile } from '@/components/ui/card';
import { ErrorState, Loading } from '@/components/ui/states';
import { api } from '@/lib/api';
import { count, nairaShort } from '@/lib/platform';

interface Overview {
  tenants: { total: number; byStatus: Record<string, number>; byVertical: Record<string, number>; byPlan: Record<string, number>; newLast30Days: number; activeLast30Days: number };
  mrrKobo: number;
  bookingsLast30Days: number;
  thisMonth: { whatsapp: number; templates: number; sms: number; aiReplies: number; bookings: number };
  nearCaps: { tenant: { id: string; name: string }; plan: { name: string }; percent: { whatsapp: number | null; ai: number | null } }[];
  failedNotificationsLast7Days: number;
  queues: { failed: number; waiting: number };
}
interface Health {
  status: string;
  postgres: string;
  redis: string;
  workers: string;
}

export default function AdminOverview() {
  const [onboarding, setOnboarding] = useState(false);
  const o = useQuery({ queryKey: ['platform', 'overview'], queryFn: () => api<Overview>('/platform/overview'), refetchInterval: 60_000 });
  const health = useQuery({ queryKey: ['health'], queryFn: () => api<Health>('/health', { auth: false }), refetchInterval: 30_000, retry: false });
  const month = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'Africa/Lagos' }).format(new Date());

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        overline={month}
        title="Platform overview"
        actions={
          <Button onClick={() => setOnboarding(true)}>
            <Plus strokeWidth={2} aria-hidden /> Onboard a business
          </Button>
        }
      />
      {o.isPending ? (
        <Loading />
      ) : o.isError ? (
        <ErrorState error={o.error} retry={() => void o.refetch()} />
      ) : (
        <>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-4">
            <StatTile
              label="Active businesses"
              value={count(o.data.tenants.byStatus.active ?? 0)}
              note={`${o.data.tenants.byStatus.onboarding ?? 0} onboarding · ${o.data.tenants.byStatus.suspended ?? 0} suspended`}
            />
            <StatTile label="Monthly revenue" value={nairaShort(o.data.mrrKobo)} note="Active businesses × plan price" />
            <StatTile label="Bookings, last 30 days" value={count(o.data.bookingsLast30Days)} note="Across all businesses" />
            <StatTile
              label="WhatsApp messages"
              value={count(o.data.thisMonth.whatsapp)}
              note={`This month · ${o.data.thisMonth.whatsapp ? Math.round(((o.data.thisMonth.whatsapp - o.data.thisMonth.templates) / o.data.thisMonth.whatsapp) * 100) : 0}% service replies`}
            />
          </div>
          <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <Card>
              <CardTitle className="mb-4">Near their limits</CardTitle>
              {o.data.nearCaps.length ? (
                <ul className="flex flex-col gap-4">
                  {o.data.nearCaps.map((n) => {
                    const wa = n.percent.whatsapp ?? 0;
                    const ai = n.percent.ai ?? 0;
                    const which = wa >= ai ? 'WhatsApp messages' : 'AI replies';
                    const pct = Math.max(wa, ai);
                    return (
                      <li key={n.tenant.id}>
                        <Link href={`/admin/businesses/${n.tenant.id}`} className="block rounded-[var(--radius-control)] hover:bg-page">
                          <Meter label={n.tenant.name} value={`${which} · ${Math.round(pct)}%`} pct={pct} />
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="text-base text-ink-soft">No business has used 80% of a monthly limit yet.</p>
              )}
            </Card>
            <section aria-labelledby="health-title" className="on-dark rounded-[var(--radius-card)] bg-night p-5 text-white sm:p-6">
              <h2 id="health-title" className="mb-4 font-heading text-base font-semibold tracking-[0.04em] uppercase">
                System health
              </h2>
              <dl className="flex flex-col">
                {[
                  ['API and database', health.isError ? 'Not reachable' : health.data ? (health.data.postgres === 'up' && health.data.status === 'ok' ? 'Up' : 'Problem') : '…', health.data?.postgres === 'up'],
                  ['Cache and queues', health.data ? (health.data.redis === 'up' ? 'Up' : 'Down') : '…', health.data?.redis === 'up'],
                  ['Background workers', health.data ? (health.data.workers === 'up' ? 'Up' : 'Down') : '…', health.data?.workers === 'up'],
                  ['Failed jobs', count(o.data.queues.failed), o.data.queues.failed === 0],
                  ['Jobs waiting', count(o.data.queues.waiting), true],
                  ['Undelivered messages, 7 days', count(o.data.failedNotificationsLast7Days), o.data.failedNotificationsLast7Days === 0],
                ].map(([k, v, ok]) => (
                  <div key={String(k)} className="flex justify-between gap-4 border-t border-night-line py-2.5 first:border-t-0">
                    <dt className="text-night-ink">{k}</dt>
                    <dd className={ok ? 'font-semibold text-leaf' : 'font-semibold text-white'}>{v}</dd>
                  </div>
                ))}
              </dl>
            </section>
          </div>
        </>
      )}
      <OnboardDialog open={onboarding} onClose={() => setOnboarding(false)} />
    </div>
  );
}
