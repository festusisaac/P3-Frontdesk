'use client';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Building2, Plus, Search } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { PageHeader } from '@/components/brand';
import { OnboardDialog } from '@/components/onboard-dialog';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Chip, TenantChip } from '@/components/ui/chip';
import { Field, Input, Select } from '@/components/ui/field';
import { Empty, ErrorState, Skeleton } from '@/components/ui/states';
import { api } from '@/lib/api';
import { VERTICAL_LABEL } from '@/lib/format';
import { capText, count, useUsage, type TenantListItem } from '@/lib/platform';

export default function BusinessesPage() {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [vertical, setVertical] = useState('');
  const [onboarding, setOnboarding] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  const list = useInfiniteQuery({
    queryKey: ['platform', 'tenants', query, status, vertical],
    queryFn: ({ pageParam }) => {
      const s = new URLSearchParams({ limit: '25' });
      if (query) s.set('q', query);
      if (status) s.set('status', status);
      if (vertical) s.set('vertical', vertical);
      if (pageParam) s.set('cursor', pageParam);
      return api<{ total: number; items: TenantListItem[]; nextCursor: string | null }>(`/platform/tenants?${s}`);
    },
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const usage = useUsage();
  const byId = new Map((usage.data?.tenants ?? []).map((u) => [u.tenant.id, u]));
  const rows = list.data?.pages.flatMap((p) => p.items) ?? [];
  const total = list.data?.pages[0]?.total;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Businesses"
        description={total != null ? `${count(total)} ${total === 1 ? 'business' : 'businesses'}${query || status || vertical ? ' match' : ''}.` : undefined}
        actions={
          <Button onClick={() => setOnboarding(true)}>
            <Plus strokeWidth={2} aria-hidden /> Onboard a business
          </Button>
        }
      />
      <div className="flex flex-wrap items-end gap-3">
        <div className="relative w-full max-w-sm">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 size-[18px] -translate-y-1/2 text-ink-soft" strokeWidth={2} aria-hidden />
          <label htmlFor="biz-search" className="sr-only">
            Search businesses
          </label>
          <Input id="biz-search" type="search" className="pl-10" placeholder="Search by name or web address" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Field label="Status" className="w-40">
          {(a) => (
            <Select {...a} value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All</option>
              <option value="active">Active</option>
              <option value="onboarding">Onboarding</option>
              <option value="suspended">Suspended</option>
            </Select>
          )}
        </Field>
        <Field label="Type" className="w-40">
          {(a) => (
            <Select {...a} value={vertical} onChange={(e) => setVertical(e.target.value)}>
              <option value="">All</option>
              {(['salon', 'hotel', 'clinic', 'general_sme'] as const).map((v) => (
                <option key={v} value={v}>
                  {VERTICAL_LABEL[v]}
                </option>
              ))}
            </Select>
          )}
        </Field>
      </div>
      <Card className="p-0 sm:p-0">
        {list.isPending ? (
          <Skeleton className="p-5" rows={6} />
        ) : list.isError ? (
          <ErrorState className="px-5" error={list.error} retry={() => void list.refetch()} />
        ) : !rows.length ? (
          <Empty className="px-5" icon={Building2} title={query || status || vertical ? 'No businesses match' : 'No businesses yet'}>
            {query || status || vertical ? 'Try a different search or filter.' : 'Onboard the first business to get started.'}
          </Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-base">
              <caption className="sr-only">Businesses on P3 FrontDesk</caption>
              <thead>
                <tr className="text-sm font-semibold tracking-[0.06em] text-ink-soft uppercase">
                  <th scope="col" className="px-5 py-3.5 font-semibold">Business</th>
                  <th scope="col" className="px-3 py-3.5 font-semibold">Type</th>
                  <th scope="col" className="px-3 py-3.5 font-semibold">Plan</th>
                  <th scope="col" className="px-3 py-3.5 font-semibold">WhatsApp</th>
                  <th scope="col" className="px-3 py-3.5 font-semibold">Messages</th>
                  <th scope="col" className="px-5 py-3.5 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((t) => {
                  const u = byId.get(t.id);
                  return (
                    <tr key={t.id} className="border-t border-line-soft hover:bg-page">
                      <th scope="row" className="px-5 py-2 font-normal">
                        <Link href={`/admin/businesses/${t.id}`} className="flex min-h-11 flex-col justify-center hover:underline">
                          <span className="font-semibold">{t.name}</span>
                          <span className="text-sm text-ink-soft">/b/{t.slug}</span>
                        </Link>
                      </th>
                      <td className="px-3 py-2">{VERTICAL_LABEL[t.vertical] ?? t.vertical}</td>
                      <td className="px-3 py-2">{t.plan.name}</td>
                      <td className="px-3 py-2">
                        {t.whatsapp.connected ? (
                          <Chip tone={t.whatsapp.templatesEnabled ? 'good' : 'outline'}>{t.whatsapp.templatesEnabled ? 'Connected' : 'Templates pending'}</Chip>
                        ) : (
                          <Chip>Not connected</Chip>
                        )}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">{u ? `${count(u.whatsapp.total)} / ${capText(u.plan.waMessageCap)}` : '—'}</td>
                      <td className="px-5 py-2">
                        <TenantChip status={t.status} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {list.hasNextPage && (
        <Button variant="secondary" className="self-start" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
          {list.isFetchingNextPage ? 'Loading…' : 'Show more'}
        </Button>
      )}
      <OnboardDialog open={onboarding} onClose={() => setOnboarding(false)} />
    </div>
  );
}
