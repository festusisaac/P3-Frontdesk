'use client';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Bot, ChevronDown, Image as ImageIcon, Info, MessageSquare, Mic, Search, Wrench } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { staffReplySchema } from '@p3/shared';
import { Button, ButtonLink } from '@/components/ui/button';
import { BookingChip, Chip } from '@/components/ui/chip';
import { FormError, Input, Textarea } from '@/components/ui/field';
import { Empty, ErrorState, Loading, Skeleton } from '@/components/ui/states';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { ago, dayLabel, handoffLabel, isoDay, naira, phone, shortDate, time } from '@/lib/format';
import { formResolver } from '@/lib/zod-messages';
import type { Booking, Conversation, Customer, Page } from '@/lib/types';
import { cn } from '@/lib/utils';

type Tab = 'human' | 'ai' | 'closed';
const TAB_QUERY: Record<Tab, string> = { human: 'mode=HUMAN&status=open', ai: 'mode=AI&status=open', closed: 'status=closed' };

interface ToolCall {
  name: string;
  args?: unknown;
  result?: unknown;
}
interface Message {
  id: string;
  direction: 'in' | 'out';
  sender: 'customer' | 'ai' | 'staff' | 'system';
  senderUserId: string | null;
  type: 'text' | 'audio' | 'interactive' | 'template' | 'image' | 'other';
  body: string | null;
  transcript: string | null;
  templateName: string | null;
  status: 'received' | 'queued' | 'sent' | 'delivered' | 'read' | 'failed';
  error: string | null;
  toolCalls: { tools?: ToolCall[] } | null;
  createdAt: string;
}
interface Thread extends Page<Message> {
  conversation: Conversation & { customer: Customer; assignedUser: { id: string; name: string | null } | null };
  customerBookings: Booking[];
}

const TOOL_LABEL: Record<string, string> = {
  list_services: 'looked up services',
  list_room_types: 'looked up room types',
  check_availability: 'checked free times',
  create_booking: 'made a booking',
  cancel_booking: 'cancelled a booking',
  reschedule_booking: 'moved a booking',
  get_my_bookings: 'looked up their bookings',
  get_business_info: 'looked up your business details',
  search_knowledge_base: 'searched your answers',
  join_queue: 'added them to the queue',
  get_queue_status: 'checked the queue',
  capture_lead: 'saved their details',
  escalate_to_human: 'handed the chat to you',
};

function preview(m: Conversation['messages']) {
  const last = m?.[0];
  if (!last) return 'No messages yet';
  if (last.type === 'audio') return `Voice note${last.transcript ? `: ${last.transcript}` : ''}`;
  if (last.type === 'image') return 'Photo';
  return last.body ?? '';
}

function tagFor(c: Conversation): { label: string; tone: 'good' | 'dark' | 'neutral' } {
  if (c.status === 'closed') return { label: 'Closed', tone: 'neutral' };
  if (c.mode === 'AI') return { label: 'AI', tone: 'good' };
  const answered = c.lastStaffReplyAt && c.handoffAt && c.lastStaffReplyAt > c.handoffAt;
  return answered ? { label: 'Staff', tone: 'dark' } : { label: 'Needs you', tone: 'dark' };
}

/** Customers can be messaged freely for 24 hours after their last message; after that only templates or SMS. */
function windowText(c: Conversation) {
  if (!c.lastCustomerMessageAt) return 'Window closed: replies go by SMS';
  const left = 24 - (Date.now() - new Date(c.lastCustomerMessageAt).getTime()) / 3_600_000;
  if (left <= 0) return 'Window closed: replies go by SMS';
  return left < 1 ? 'Window open, under 1 h left' : `Window open, ${Math.floor(left)} h left`;
}

// ───────────── Conversation list ─────────────
function ConversationList({ tab, selected, onTab, onSelect }: { tab: Tab; selected?: string; onTab: (t: Tab) => void; onSelect: (id: string) => void }) {
  const [search, setSearch] = useState('');
  const q = useInfiniteQuery({
    queryKey: ['conversations', 'list', tab],
    queryFn: ({ pageParam }) =>
      api<Page<Conversation> & { counts: Record<string, number> }>(`/admin/conversations?${TAB_QUERY[tab]}&limit=30${pageParam ? `&cursor=${pageParam}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const counts = q.data?.pages[0]?.counts ?? {};
  const all = q.data?.pages.flatMap((p) => p.items) ?? [];
  const term = search.trim().toLowerCase();
  const items = term ? all.filter((c) => (c.customer.name ?? '').toLowerCase().includes(term) || c.customer.phoneE164.includes(term.replace(/\s/g, ''))) : all;
  const tabs: { id: Tab; label: string }[] = [
    { id: 'human', label: `Needs you${counts.HUMAN ? ` · ${counts.HUMAN}` : ''}` },
    { id: 'ai', label: `AI${counts.AI ? ` · ${counts.AI}` : ''}` },
    { id: 'closed', label: 'Closed' },
  ];
  return (
    <section aria-label="Conversations" className="flex min-h-0 flex-col border-line bg-card lg:border-r">
      <div className="flex flex-col gap-3.5 px-5 pt-6 pb-3">
        <h1 className="font-heading text-display font-bold uppercase">Inbox</h1>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="chat-search" className="text-sm font-semibold">
            Search chats
          </label>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-soft" strokeWidth={2} aria-hidden />
            <Input id="chat-search" type="search" placeholder="Name or phone number" className="bg-page pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
        </div>
        <div role="group" aria-label="Show chats" className="flex flex-wrap gap-1.5">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-pressed={tab === t.id}
              onClick={() => onTab(t.id)}
              className={cn(
                'min-h-11 rounded-full px-3.5 text-sm',
                tab === t.id ? 'bg-ink font-semibold text-white' : 'border border-field bg-card font-medium text-ink hover:bg-page',
              )}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {q.isLoading ? (
          <Skeleton rows={6} className="px-5" />
        ) : q.error ? (
          <ErrorState error={q.error} retry={() => q.refetch()} className="px-5" />
        ) : !items.length ? (
          <Empty icon={MessageSquare} title={term ? 'No chats match your search' : tab === 'human' ? 'Nothing needs you' : tab === 'ai' ? 'No open AI chats' : 'No closed chats'} className="px-5">
            {term ? 'Try a different name or number.' : tab === 'human' ? 'When the AI hands a chat over, it shows up here.' : undefined}
          </Empty>
        ) : (
          <ul>
            {items.map((c) => {
              const tag = tagFor(c);
              return (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => onSelect(c.id)}
                    aria-current={selected === c.id ? 'true' : undefined}
                    className={cn('flex min-h-[88px] w-full flex-col gap-1.5 border-t border-line-soft px-5 py-3.5 text-left', selected === c.id ? 'bg-page' : 'bg-card hover:bg-page/60')}
                  >
                    <span className="flex w-full justify-between gap-2">
                      <span className="truncate text-base font-semibold">{c.customer.name ?? phone(c.customer.phoneE164)}</span>
                      <span className="shrink-0 text-sm text-ink-soft">{c.lastMessageAt ? ago(c.lastMessageAt) : ''}</span>
                    </span>
                    <span className="w-full truncate text-sm text-stone-ink">{preview(c.messages)}</span>
                    <Chip tone={tag.tone} className="self-start px-2 py-0.5 uppercase">
                      {tag.label}
                    </Chip>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {q.hasNextPage && !term && (
          <div className="p-4">
            <Button variant="secondary" block onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage}>
              {q.isFetchingNextPage ? 'Loading…' : 'Show older chats'}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}

// ───────────── Thread ─────────────
function ToolLog({ tools }: { tools: ToolCall[] }) {
  return (
    <details className="group text-sm text-deep">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 font-semibold">
        <Wrench className="size-3.5" strokeWidth={2} aria-hidden />
        The AI {tools.map((t) => TOOL_LABEL[t.name] ?? t.name.replace(/_/g, ' ')).join(', ')}
        <ChevronDown className="size-3.5 transition-transform group-open:rotate-180" strokeWidth={2} aria-hidden />
      </summary>
      <pre className="mt-1 max-h-64 overflow-auto rounded-md bg-card/70 p-2 text-sm whitespace-pre-wrap text-ink">
        {tools.map((t) => `${t.name}(${JSON.stringify(t.args ?? {})})\n→ ${JSON.stringify(t.result ?? null).slice(0, 600)}`).join('\n\n')}
      </pre>
    </details>
  );
}

const STATUS_LABEL: Record<Message['status'], string> = {
  received: '',
  queued: 'Sending',
  sent: 'Sent',
  delivered: 'Delivered',
  read: 'Read',
  failed: 'Not delivered',
};

function Bubble({ m, tz, staffName }: { m: Message; tz: string; staffName: (id: string | null) => string }) {
  const inbound = m.direction === 'in';
  const text = m.type === 'audio' ? m.transcript : m.body;
  const meta = [time(m.createdAt, tz), !inbound && STATUS_LABEL[m.status]].filter(Boolean).join(' · ');
  const tools = m.toolCalls?.tools?.filter((t) => t.name) ?? [];
  const label =
    m.sender === 'ai' ? 'AI receptionist' : m.sender === 'staff' ? `${staffName(m.senderUserId)} · staff` : m.sender === 'system' ? (m.templateName ? 'Automatic message' : 'Automatic message') : null;
  return (
    <div
      className={cn(
        'flex max-w-[min(70%,560px)] flex-col gap-1.5 px-3.5 py-3',
        inbound
          ? 'self-start rounded-[4px_14px_14px_14px] border border-line bg-card'
          : m.sender === 'staff'
            ? 'on-dark self-end rounded-[14px_4px_14px_14px] bg-ink text-white'
            : m.sender === 'system'
              ? 'self-end rounded-[14px_4px_14px_14px] bg-stone'
              : 'self-end rounded-[14px_4px_14px_14px] bg-leaf',
      )}
    >
      {label && <span className={cn('text-sm font-bold tracking-[0.06em] uppercase', m.sender === 'staff' ? 'text-leaf' : 'text-deep')}>{label}</span>}
      {m.type === 'audio' && (
        <span className="flex items-center gap-2 text-sm font-semibold">
          <Mic className="size-4 text-green" strokeWidth={2} aria-hidden />
          Voice note
        </span>
      )}
      {m.type === 'image' && (
        <span className="flex items-center gap-2 text-sm font-semibold">
          <ImageIcon className="size-4 text-green" strokeWidth={2} aria-hidden />
          Photo (open WhatsApp to view it)
        </span>
      )}
      {text ? (
        <span className="text-base whitespace-pre-wrap">{m.type === 'audio' ? `“${text}”` : text}</span>
      ) : m.type === 'audio' ? (
        <span className="text-base text-ink-soft">We couldn’t transcribe this voice note.</span>
      ) : null}
      {tools.length > 0 && <ToolLog tools={tools} />}
      <span className={cn('text-sm', m.sender === 'staff' ? 'text-night-ink' : inbound ? 'text-ink-soft' : 'text-deep')}>
        {m.type === 'audio' ? `Transcript · ${meta}` : meta}
      </span>
      {m.status === 'failed' && <span className="text-sm font-semibold text-danger">{m.error ?? 'This message wasn’t delivered.'}</span>}
    </div>
  );
}

function ReplyBox({ conv }: { conv: Thread['conversation'] }) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [queued, setQueued] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<{ text: string }>({ resolver: formResolver(staffReplySchema) });
  const send = handleSubmit(async ({ text }) => {
    setError(null);
    setQueued(null);
    try {
      const r = await api<{ queued?: boolean; channel?: string }>(`/admin/conversations/${conv.id}/messages`, { method: 'POST', body: { text } });
      const short = `“${text.length > 60 ? `${text.slice(0, 60)}…` : text}”`;
      // Queued: WhatsApp or SMS was briefly unavailable and the API keeps retrying.
      if (r?.queued) setQueued(`${short} is waiting to send. We’ll keep trying.`);
      // SMS replies are sent but not stored in the WhatsApp thread.
      else if (r?.channel === 'sms') setQueued(`${short} was sent by SMS, because the WhatsApp window is closed. SMS replies don’t show in this chat.`);
      reset({ text: '' });
      await qc.invalidateQueries({ queryKey: ['messages', conv.id] });
      await qc.invalidateQueries({ queryKey: ['conversations'] });
    } catch (e) {
      setError(e instanceof ApiError && e.code === 'WINDOW_CLOSED' ? 'This customer hasn’t messaged in 24 hours and can’t get SMS, so we can’t reach them right now.' : errorMessage(e));
    }
  });
  const windowOpen = !windowText(conv).startsWith('Window closed');
  return (
    <form onSubmit={send} className="flex flex-col gap-2 border-t border-line bg-card px-4 py-4 sm:px-6">
      <FormError>{error}</FormError>
      {queued && (
        <p role="status" className="rounded-[var(--radius-control)] bg-stone px-3.5 py-3 text-sm text-stone-ink">
          {queued}
        </p>
      )}
      <div className="flex items-end gap-3">
        <div className="flex flex-1 flex-col gap-1.5">
          <label htmlFor="reply" className="text-sm font-semibold">
            {windowOpen ? 'Reply on WhatsApp' : 'Reply by SMS'}
          </label>
          <Textarea
            id="reply"
            rows={2}
            placeholder="Type a reply…"
            className="min-h-12 resize-y"
            aria-invalid={!!errors.text}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send();
            }}
            {...register('text')}
          />
        </div>
        <Button type="submit" disabled={isSubmitting}>
          {isSubmitting ? 'Sending…' : 'Send'}
        </Button>
      </div>
      {conv.mode === 'AI' && <span className="text-sm text-ink-soft">Sending a reply takes the chat over from the AI.</span>}
    </form>
  );
}

function CustomerPanel({ thread, tz }: { thread: Thread; tz: string }) {
  const c = thread.conversation;
  const bookings = thread.customerBookings.slice(0, 3);
  const newBooking = `/dashboard/calendar?new=1&phone=${encodeURIComponent(c.customer.phoneE164)}${c.customer.name ? `&name=${encodeURIComponent(c.customer.name)}` : ''}`;
  return (
    <aside aria-label="Customer details" className="flex flex-col gap-5 bg-card px-5 py-6">
      <div className="flex flex-col gap-1">
        <span className="text-sm font-bold tracking-[0.08em] text-deep uppercase">Customer</span>
        <span className="text-base font-bold">{c.customer.name ?? 'Name not given'}</span>
        <span className="text-sm text-ink-soft">{phone(c.customer.phoneE164)}</span>
        {c.customer.createdAt && <span className="text-sm text-ink-soft">Customer since {shortDate(c.customer.createdAt, tz)}</span>}
      </div>
      <div className="flex flex-col gap-2.5">
        <span className="text-sm font-bold tracking-[0.08em] text-deep uppercase">Bookings</span>
        {bookings.length ? (
          bookings.map((b) => (
            <div key={b.id} className="flex flex-col gap-1 rounded-[10px] border border-line p-3 text-sm">
              <span className="font-semibold">{b.service?.name ?? b.resource.name}</span>
              <span className="text-ink-soft">
                {b.startsAt ? `${dayLabel(b.startsAt, tz)}, ${time(b.startsAt, tz)} · ${b.resource.name}` : `${shortDate(b.checkInDate!, 'UTC')} to ${shortDate(b.checkOutDate!, 'UTC')}`}
              </span>
              <span className="flex items-center gap-2 text-ink-soft">
                {b.refCode} · {naira(b.totalKobo)} <BookingChip status={b.status} />
              </span>
            </div>
          ))
        ) : (
          <span className="text-sm text-ink-soft">No bookings yet.</span>
        )}
        <ButtonLink href={newBooking}>New booking</ButtonLink>
      </div>
      {c.customer.notes && (
        <div className="flex flex-col gap-2">
          <span className="text-sm font-bold tracking-[0.08em] text-deep uppercase">Notes</span>
          <span className="text-sm whitespace-pre-wrap text-stone-ink">{c.customer.notes}</span>
        </div>
      )}
      {c.mode === 'HUMAN' && (
        <div className="flex flex-col gap-2">
          <span className="text-sm font-bold tracking-[0.08em] text-deep uppercase">Why it came to you</span>
          <span className="text-sm text-stone-ink">{handoffLabel(c.handoffReason)}</span>
          {c.summary && <span className="text-sm text-stone-ink">{c.summary}</span>}
        </div>
      )}
      <Link href={`/dashboard/customers?q=${encodeURIComponent(c.customer.phoneE164)}`} className="flex min-h-11 items-center text-sm font-semibold text-deep">
        Open customer record
      </Link>
    </aside>
  );
}

function ThreadView({ id, tz, onBack }: { id: string; tz: string; onBack: () => void }) {
  const qc = useQueryClient();
  const { session } = useAuth();
  const [details, setDetails] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const q = useInfiniteQuery({
    queryKey: ['messages', id],
    queryFn: ({ pageParam }) => api<Thread>(`/admin/conversations/${id}/messages?limit=40${pageParam ? `&cursor=${pageParam}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const first = q.data?.pages[0];
  const messages = useMemo(() => (q.data?.pages.flatMap((p) => p.items) ?? []).slice().reverse(), [q.data]);
  const newest = messages[messages.length - 1]?.id;
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [newest]);

  const action = useMutation({
    mutationFn: (a: 'takeover' | 'release' | 'close') => api(`/admin/conversations/${id}/${a}`, { method: 'POST' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['messages', id] });
      void qc.invalidateQueries({ queryKey: ['conversations'] });
    },
  });

  if (q.isLoading) return <Loading className="px-6" />;
  if (q.error || !first) return <ErrorState error={q.error} retry={() => q.refetch()} className="px-6" />;
  const conv = first.conversation;
  const staffName = (uid: string | null) =>
    uid && uid === session?.user.id ? (session.user.name ?? 'You') : uid && conv.assignedUser?.id === uid ? (conv.assignedUser.name ?? 'Team') : 'Team';

  // Day separators and the hand-over marker, in time order
  const rows: ({ kind: 'day'; label: string } | { kind: 'msg'; m: Message } | { kind: 'handoff' })[] = [];
  let lastDay = '';
  let handoffShown = !conv.handoffAt || conv.mode === 'AI';
  for (const m of messages) {
    const day = isoDay(new Date(m.createdAt), tz);
    if (day !== lastDay) {
      rows.push({ kind: 'day', label: day === isoDay(new Date(), tz) ? 'Today' : dayLabel(m.createdAt, tz) });
      lastDay = day;
    }
    if (!handoffShown && m.createdAt > conv.handoffAt!) {
      rows.push({ kind: 'handoff' });
      handoffShown = true;
    }
    rows.push({ kind: 'msg', m });
  }
  if (!handoffShown) rows.push({ kind: 'handoff' });

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <section aria-label={`Chat with ${conv.customer.name ?? phone(conv.customer.phoneE164)}`} className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-card px-4 py-3 sm:px-6">
          <div className="flex min-w-0 items-center gap-2">
            <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Back to chats" onClick={onBack}>
              <ArrowLeft strokeWidth={2} aria-hidden />
            </Button>
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="truncate text-base font-bold">{conv.customer.name ?? phone(conv.customer.phoneE164)}</span>
              <span className="text-sm text-ink-soft">
                {phone(conv.customer.phoneE164)} · {conv.channel === 'whatsapp' ? 'WhatsApp' : 'Web'} · {windowText(conv)}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            {conv.status === 'closed' ? (
              <Chip tone="neutral">CLOSED</Chip>
            ) : conv.mode === 'HUMAN' ? (
              <>
                <Chip tone="dark" className="tracking-[0.04em]">
                  YOU ARE ANSWERING
                </Chip>
                <Button variant="outline" onClick={() => action.mutate('release')} disabled={action.isPending}>
                  <Bot strokeWidth={2} aria-hidden />
                  Hand back to AI
                </Button>
              </>
            ) : (
              <>
                <Chip tone="good" className="tracking-[0.04em]">
                  AI IS ANSWERING
                </Chip>
                <Button onClick={() => action.mutate('takeover')} disabled={action.isPending}>
                  Take over
                </Button>
              </>
            )}
            {conv.status === 'open' && (
              <Button variant="secondary" onClick={() => action.mutate('close')} disabled={action.isPending}>
                Close chat
              </Button>
            )}
            <Button variant="ghost" size="icon" className="xl:hidden" aria-label="Customer details" aria-expanded={details} onClick={() => setDetails((d) => !d)}>
              <Info strokeWidth={2} aria-hidden />
            </Button>
          </div>
          {action.error && <p className="w-full text-sm text-danger">{errorMessage(action.error)}</p>}
        </header>
        {details && (
          <div className="max-h-[50%] overflow-y-auto border-b border-line xl:hidden">
            <CustomerPanel thread={first} tz={tz} />
          </div>
        )}
        <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-4 py-6 sm:px-6" aria-live="polite" aria-relevant="additions">
          {q.hasNextPage && (
            <Button variant="secondary" className="self-center" onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage}>
              {q.isFetchingNextPage ? 'Loading…' : 'Load earlier messages'}
            </Button>
          )}
          {!messages.length && <Empty title="No messages yet" />}
          {rows.map((r, i) =>
            r.kind === 'day' ? (
              <div key={`d${i}`} className="self-center text-sm font-semibold text-ink-soft uppercase">
                {r.label}
              </div>
            ) : r.kind === 'handoff' ? (
              <div key="handoff" className="self-center rounded-full bg-stone px-3.5 py-2 text-center text-sm font-medium text-stone-ink">
                Handed to staff: {handoffLabel(conv.handoffReason).toLowerCase()}
              </div>
            ) : (
              <Bubble key={r.m.id} m={r.m} tz={tz} staffName={staffName} />
            ),
          )}
          <div ref={bottom} />
        </div>
        {conv.status === 'open' ? (
          <ReplyBox conv={conv} />
        ) : (
          <p className="border-t border-line bg-card px-6 py-4 text-base text-ink-soft">This chat is closed. It opens again when the customer sends a new message.</p>
        )}
      </section>
      <div className="hidden w-[300px] shrink-0 overflow-y-auto border-l border-line bg-card xl:block">
        <CustomerPanel thread={first} tz={tz} />
      </div>
    </div>
  );
}

function Inbox() {
  const router = useRouter();
  const params = useSearchParams();
  const tab = (params.get('tab') as Tab) || (params.get('mode') === 'AI' ? 'ai' : 'human');
  const selected = params.get('c') ?? undefined;
  const tz = 'Africa/Lagos';
  const set = (next: { tab?: Tab; c?: string | null }) => {
    const p = new URLSearchParams();
    p.set('tab', next.tab ?? tab);
    const c = next.c === undefined ? selected : next.c;
    if (c) p.set('c', c);
    router.replace(`/dashboard/inbox?${p.toString()}`);
  };
  return (
    <div className="-mx-4 -my-6 flex h-[calc(100dvh-60px)] sm:-mx-6 lg:-mx-10 lg:-my-8 lg:h-dvh">
      <div className={cn('w-full min-w-0 flex-col lg:flex lg:w-[340px] lg:shrink-0', selected ? 'hidden' : 'flex')}>
        <ConversationList tab={tab} selected={selected} onTab={(t) => set({ tab: t })} onSelect={(c) => set({ c })} />
      </div>
      <div className={cn('min-w-0 flex-1 flex-col lg:flex', selected ? 'flex' : 'hidden')}>
        {selected ? (
          <ThreadView key={selected} id={selected} tz={tz} onBack={() => set({ c: null })} />
        ) : (
          <Empty icon={MessageSquare} title="Pick a chat" className="m-auto items-center text-center">
            Choose a conversation on the left to read it and reply.
          </Empty>
        )}
      </div>
    </div>
  );
}

export default function InboxPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Inbox />
    </Suspense>
  );
}
