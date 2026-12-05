'use client';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, Download, MessageCircle, Search, ShieldAlert, Users } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { updateCustomerSchema } from '@p3/shared';
import { PageHeader } from '@/components/brand';
import { Button, ButtonLink } from '@/components/ui/button';
import { BookingChip, Chip } from '@/components/ui/chip';
import { Card, CardTitle } from '@/components/ui/card';
import { Dialog, DialogActions } from '@/components/ui/dialog';
import { Checkbox, Field, FormError, Input, Textarea } from '@/components/ui/field';
import { Empty, ErrorState, Loading, Skeleton } from '@/components/ui/states';
import { api, download, errorMessage } from '@/lib/api';
import { useCan } from '@/lib/auth';
import { dayRange, phone } from '@/lib/format';
import { useTenant } from '@/lib/queries';
import type { Customer, Page } from '@/lib/types';
import { cn } from '@/lib/utils';
import { formResolver } from '@/lib/zod-messages';

type Row = Customer & { createdAt: string; _count: { bookings: number } };
interface Detail extends Customer {
  createdAt: string;
  bookings: { id: string; refCode: string; status: string; startsAt: string | null; checkInDate: string | null; service: { name: string } | null; resource: { name: string } }[];
  tickets: { id: string; ticketNo: string; status: string; joinedAt: string }[];
  conversations: { id: string; mode: string; status: string; lastMessageAt: string | null }[];
}

const erased = (c: Customer) => c.phoneE164.startsWith('deleted:');
const display = (c: Customer) => (erased(c) ? 'Erased customer' : (c.name ?? phone(c.phoneE164)));

export default function CustomersPage() {
  return (
    <Suspense>
      <Customers />
    </Suspense>
  );
}

function Customers() {
  const can = useCan();
  const router = useRouter();
  const params = useSearchParams();
  // Local state switches the panel at once; the URL follows so the view survives a reload.
  const [selected, setSelected] = useState(params.get('id'));
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [exportError, setExportError] = useState<string>();
  const [exporting, setExporting] = useState(false);

  // Search as you type, after a short pause.
  useEffect(() => {
    const t = setTimeout(() => setQuery(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  const list = useInfiniteQuery({
    queryKey: ['customers', query],
    queryFn: ({ pageParam }) => {
      const s = new URLSearchParams({ limit: '30' });
      if (query) s.set('q', query);
      if (pageParam) s.set('cursor', pageParam);
      return api<Page<Row>>(`/admin/customers?${s}`);
    },
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const rows = list.data?.pages.flatMap((p) => p.items) ?? [];
  const select = (id: string | null) => {
    setSelected(id);
    router.replace(id ? `/dashboard/customers?id=${id}` : '/dashboard/customers', { scroll: false });
  };

  const exportCsv = async () => {
    setExportError(undefined);
    setExporting(true);
    try {
      await download('/admin/customers/export.csv', 'customers.csv');
    } catch (e) {
      setExportError(errorMessage(e));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Customers"
        description="Everyone who has booked, chatted or queued with you."
        actions={
          can('viewReports') && (
            <Button variant="secondary" disabled={exporting} onClick={() => void exportCsv()}>
              <Download strokeWidth={2} aria-hidden /> {exporting ? 'Exporting…' : 'Export CSV'}
            </Button>
          )
        }
      />
      <FormError>{exportError}</FormError>
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-[minmax(0,1fr)_400px]">
        <div className="flex flex-col gap-4">
          <div className="relative max-w-md">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 size-[18px] -translate-y-1/2 text-ink-soft" strokeWidth={2} aria-hidden />
            <label htmlFor="customer-search" className="sr-only">
              Search customers
            </label>
            <Input id="customer-search" type="search" className="pl-10" placeholder="Search by name, phone or email" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <Card className="p-0 sm:p-0">
            {list.isPending ? (
              <Skeleton className="p-5" rows={6} />
            ) : list.isError ? (
              <ErrorState className="px-5" error={list.error} retry={() => void list.refetch()} />
            ) : !rows.length ? (
              <Empty className="px-5" icon={Users} title={query ? 'Nobody matches that search' : 'No customers yet'}>
                {query ? 'Try part of their name or the last digits of their phone number.' : 'People appear here once they message you, book or join the queue.'}
              </Empty>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[620px] text-left text-base">
                  <caption className="sr-only">Customers. Choose one to see their details.</caption>
                  <thead>
                    <tr className="text-sm font-semibold tracking-[0.06em] text-ink-soft uppercase">
                      <th scope="col" className="px-5 py-3.5 font-semibold">Name</th>
                      <th scope="col" className="px-3 py-3.5 font-semibold">Phone</th>
                      <th scope="col" className="px-3 py-3.5 font-semibold">Bookings</th>
                      <th scope="col" className="px-3 py-3.5 font-semibold">First seen</th>
                      <th scope="col" className="px-5 py-3.5 font-semibold">Reminders</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((c) => (
                      <tr key={c.id} className={cn('border-t border-line-soft', c.id === selected && 'bg-page')}>
                        <th scope="row" className="px-5 py-2 font-normal">
                          <button
                            type="button"
                            onClick={() => select(c.id)}
                            aria-current={c.id === selected ? 'true' : undefined}
                            className={cn('min-h-11 text-left font-semibold hover:underline', erased(c) && 'font-normal text-ink-soft italic')}
                          >
                            {display(c)}
                          </button>
                        </th>
                        <td className="px-3 py-2 whitespace-nowrap">{erased(c) ? '—' : phone(c.phoneE164)}</td>
                        <td className="px-3 py-2">{c._count.bookings}</td>
                        <td className="px-3 py-2 whitespace-nowrap">{dayRange(c.createdAt, c.createdAt)}</td>
                        <td className="px-5 py-2">
                          <Chip tone={c.optInSms ? 'good' : 'neutral'}>{c.optInSms ? 'On' : 'Stopped'}</Chip>
                        </td>
                      </tr>
                    ))}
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
        </div>
        {selected && <CustomerPanel key={selected} id={selected} onClose={() => select(null)} />}
      </div>
    </div>
  );
}

const notesForm = z.object({ name: z.string().trim().max(120), notes: z.string().max(2000), optInSms: z.boolean() });

function CustomerPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const can = useCan();
  const tz = useTenant().data?.timezone;
  const [note, setNote] = useState<string>();
  const [error, setError] = useState<string>();
  const [erasing, setErasing] = useState(false);
  const c = useQuery({ queryKey: ['customer', id], queryFn: () => api<Detail>(`/admin/customers/${id}`) });
  const {
    register,
    handleSubmit,
    formState: { isSubmitting, isDirty },
  } = useForm<z.infer<typeof notesForm>>({
    resolver: formResolver(notesForm),
    values: c.data ? { name: c.data.name ?? '', notes: c.data.notes ?? '', optInSms: c.data.optInSms ?? true } : undefined,
  });

  const save = handleSubmit(async (v) => {
    setError(undefined);
    setNote(undefined);
    try {
      await api(`/admin/customers/${id}`, {
        method: 'PATCH',
        body: updateCustomerSchema.parse({ name: v.name || null, notes: v.notes || null, optInSms: v.optInSms }),
      });
      await Promise.all([qc.invalidateQueries({ queryKey: ['customer', id] }), qc.invalidateQueries({ queryKey: ['customers'] })]);
      setNote('Saved.');
    } catch (e) {
      setError(errorMessage(e));
    }
  });

  const exportOne = useMutation({
    mutationFn: () => download(`/admin/customers/${id}/export`, `customer-${id.slice(0, 8)}.json`),
    onError: (e) => setError(errorMessage(e)),
  });
  const erase = useMutation({
    mutationFn: () => api(`/admin/customers/${id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      setErasing(false);
      await Promise.all([qc.invalidateQueries({ queryKey: ['customer', id] }), qc.invalidateQueries({ queryKey: ['customers'] })]);
      setNote('Erased. Their name, phone, notes and messages are gone; bookings are kept without personal details.');
    },
    onError: (e) => {
      setErasing(false);
      setError(errorMessage(e));
    },
  });

  if (c.isPending) return <Card><Loading /></Card>;
  if (c.isError) return <Card><ErrorState error={c.error} retry={() => void c.refetch()} /></Card>;
  const d = c.data;
  const gone = erased(d);
  const chat = d.conversations[0];
  const first = (d.name ?? '').split(' ')[0] || 'them';

  return (
    <div className="flex flex-col gap-6 xl:sticky xl:top-6">
      <Card>
        <div className="mb-4 flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <CardTitle className="truncate">{display(d)}</CardTitle>
            {!gone && <span className="text-base text-ink-soft">{phone(d.phoneE164)}</span>}
          </div>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
        {gone ? (
          <p className="text-base text-ink-soft">This customer’s personal details were erased on request.</p>
        ) : (
          <form onSubmit={save} noValidate className="flex flex-col gap-4">
            <FormError>{error}</FormError>
            <Field label="Name">{(a) => <Input {...a} {...register('name')} />}</Field>
            <Field label="Notes for staff" hint="Only your team sees these.">
              {(a) => <Textarea {...a} rows={3} {...register('notes')} />}
            </Field>
            <Checkbox label="Send booking reminders" hint="Turns off by itself if they reply STOP." {...register('optInSms')} />
            {note && (
              <p role="status" className="text-sm font-medium text-deep">
                {note}
              </p>
            )}
            <div className="flex flex-wrap gap-3">
              <Button type="submit" disabled={isSubmitting || !isDirty}>
                {isSubmitting ? 'Saving…' : 'Save'}
              </Button>
              {chat && (
                <ButtonLink variant="secondary" href={`/dashboard/inbox?c=${chat.id}`}>
                  <MessageCircle strokeWidth={2} aria-hidden /> Open chat
                </ButtonLink>
              )}
              {can('manageBookings') && (
                <ButtonLink
                  variant="secondary"
                  href={`/dashboard/calendar?new=1&phone=${encodeURIComponent(d.phoneE164)}&name=${encodeURIComponent(d.name ?? '')}`}
                >
                  <CalendarPlus strokeWidth={2} aria-hidden /> Book
                </ButtonLink>
              )}
            </div>
          </form>
        )}
        {gone && note && (
          <p role="status" className="mt-3 text-sm font-medium text-deep">
            {note}
          </p>
        )}
      </Card>

      <Card>
        <CardTitle className="mb-3">History</CardTitle>
        {!d.bookings.length && !d.tickets.length ? (
          <p className="text-base text-ink-soft">No bookings or queue visits yet.</p>
        ) : (
          <ul className="flex flex-col">
            {d.bookings.slice(0, 8).map((b) => (
              <li key={b.id} className="flex items-center justify-between gap-3 border-t border-line-soft py-2.5 first:border-t-0">
                <span className="flex min-w-0 flex-col">
                  <span className="truncate font-semibold">{b.service?.name ?? b.resource.name}</span>
                  <span className="text-sm text-ink-soft">
                    {b.refCode} · {(b.startsAt ?? b.checkInDate) ? dayRange(b.startsAt ?? b.checkInDate!, b.startsAt ?? b.checkInDate!, tz) : ''}
                  </span>
                </span>
                <BookingChip status={b.status} />
              </li>
            ))}
            {d.tickets.slice(0, 4).map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-3 border-t border-line-soft py-2.5">
                <span className="flex flex-col">
                  <span className="font-semibold">Walk-in {t.ticketNo}</span>
                  <span className="text-sm text-ink-soft">{dayRange(t.joinedAt, t.joinedAt, tz)}</span>
                </span>
                <Chip tone="outline">{t.status.replace('_', '-').toLowerCase()}</Chip>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {can('viewReports') && !gone && (
        <Card>
          <CardTitle className="mb-2">Privacy (NDPA)</CardTitle>
          <p className="mb-4 text-base text-ink-soft">If {first} asks what you hold about them, or asks you to delete it, use these.</p>
          <div className="flex flex-wrap gap-3">
            <Button variant="secondary" disabled={exportOne.isPending} onClick={() => exportOne.mutate()}>
              <Download strokeWidth={2} aria-hidden /> {exportOne.isPending ? 'Exporting…' : 'Export their data'}
            </Button>
            <Button variant="destructive-outline" onClick={() => setErasing(true)}>
              <ShieldAlert strokeWidth={2} aria-hidden /> Erase
            </Button>
          </div>
        </Card>
      )}

      <Dialog
        open={erasing}
        onClose={() => setErasing(false)}
        title={`Erase ${display(d)}?`}
        description="This removes their name, phone number, email, notes and message text for good. Booking records stay, without personal details, for your accounts. You can’t undo this."
      >
        <DialogActions>
          <Button variant="secondary" onClick={() => setErasing(false)}>
            Cancel
          </Button>
          <Button variant="destructive" disabled={erase.isPending} onClick={() => erase.mutate()}>
            {erase.isPending ? 'Erasing…' : 'Erase for good'}
          </Button>
        </DialogActions>
      </Dialog>
    </div>
  );
}
