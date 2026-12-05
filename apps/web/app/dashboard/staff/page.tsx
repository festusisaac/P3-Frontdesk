'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarOff, Copy, Plus, Trash2, UserPlus, Users } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { blackoutSchema, hoursSchema, inviteSchema, resourceSchema, updateMemberSchema, updateResourceSchema, type WeeklyHours } from '@p3/shared';
import { PageHeader } from '@/components/brand';
import { HoursEditor, hoursProblem } from '@/components/hours-editor';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { Dialog, DialogActions } from '@/components/ui/dialog';
import { Checkbox, Field, FormError, Input, Select } from '@/components/ui/field';
import { Empty, ErrorState, Skeleton } from '@/components/ui/states';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useAuth, useCan } from '@/lib/auth';
import { dayRange, initials, isoDay, ROLE_LABEL, zonedIso } from '@/lib/format';
import { useResources, useServices, useTenant, type Resource } from '@/lib/queries';
import { WEEKDAY_LABEL, WEEKDAYS } from '@/lib/types';
import { cn } from '@/lib/utils';
import { formResolver } from '@/lib/zod-messages';

interface Member {
  id: string;
  role: 'owner' | 'manager' | 'staff';
  onDuty: boolean;
  user: { id: string; name: string | null; email: string; phone: string | null };
  createdAt: string;
}
interface Invite {
  id: string;
  email: string;
  role: Member['role'];
  expiresAt: string;
}
interface Blackout {
  id: string;
  resourceId: string | null;
  startsAt: string;
  endsAt: string;
  reason: string | null;
  resource: { id: string; name: string } | null;
}

const TYPE_LABEL: Record<string, string> = { staff: 'Person', chair: 'Chair or station', consult_slot: 'Consulting room' };
const TYPES_FOR: Record<string, string[]> = { salon: ['staff', 'chair'], clinic: ['staff', 'consult_slot'], general_sme: ['staff', 'consult_slot'], hotel: [] };

const useTeam = () => useQuery({ queryKey: ['team'], queryFn: () => api<{ members: Member[]; invites: Invite[] }>('/admin/team') });

/** Availability rules (weekday 1–7) ↔ the weekly-hours shape the editor uses. */
function rulesToWeek(rules: Resource['availabilityRules']): WeeklyHours {
  const week = Object.fromEntries(WEEKDAYS.map((d) => [d, [] as { open: string; close: string }[]])) as WeeklyHours;
  for (const r of rules) week[WEEKDAYS[r.weekday - 1]]!.push({ open: r.startTime.slice(0, 5), close: r.endTime.slice(0, 5) });
  return week;
}
function weekToRules(week: WeeklyHours) {
  return WEEKDAYS.flatMap((d, i) => (week[d] ?? []).map((w) => ({ weekday: i + 1, startTime: w.open, endTime: w.close })));
}

export default function StaffPage() {
  const { session } = useAuth();
  const hotel = session?.tenant?.vertical === 'hotel';
  const can = useCan();
  const [inviting, setInviting] = useState(false);
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={hotel ? 'Team' : 'Staff and hours'}
        description={hotel ? 'Who can sign in to FrontDesk, and when the hotel is closed.' : 'Who customers can book, the hours they work, and time off.'}
        actions={
          can('inviteUsers') && (
            <Button onClick={() => setInviting(true)}>
              <UserPlus strokeWidth={2} aria-hidden /> Invite a team member
            </Button>
          )
        }
      />
      {!hotel && <Bookable />}
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-2">
        <TeamLogins />
        <TimeOff />
      </div>
      <InviteDialog open={inviting} onClose={() => setInviting(false)} />
    </div>
  );
}

// ── People and places customers can book ──

function Bookable() {
  const can = useCan()('manageCatalog');
  const resources = useResources();
  const team = useTeam();
  const [picked, setPicked] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const people = (resources.data ?? []).filter((r) => r.type !== 'room_category');
  const current = people.find((r) => r.id === picked) ?? people[0];
  const memberFor = (r: Resource) => team.data?.members.find((m) => m.user.id === r.userId);

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[340px_minmax(0,1fr)]">
      <section aria-labelledby="bookable-title" className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <CardTitle id="bookable-title">Who customers can book</CardTitle>
          {can && (
            <Button variant="secondary" size="sm" onClick={() => setAdding(true)}>
              <Plus strokeWidth={2} aria-hidden /> Add
            </Button>
          )}
        </div>
        {resources.isPending ? (
          <Skeleton rows={3} />
        ) : resources.isError ? (
          <ErrorState error={resources.error} retry={() => void resources.refetch()} />
        ) : !people.length ? (
          <Card>
            <Empty icon={Users} title="Nobody to book yet" action={can && <Button onClick={() => setAdding(true)}>Add a person</Button>}>
              Add each person (or chair) customers can book, then set their working hours.
            </Empty>
          </Card>
        ) : (
          <ul className="flex flex-col gap-2.5">
            {people.map((r) => {
              const m = memberFor(r);
              const on = current?.id === r.id;
              return (
                <li key={r.id}>
                  <button
                    type="button"
                    onClick={() => setPicked(r.id)}
                    aria-pressed={on}
                    className={cn(
                      'flex min-h-[76px] w-full items-center gap-3.5 rounded-[var(--radius-card)] bg-card px-4 py-3.5 text-left',
                      on ? 'border-2 border-deep' : 'border border-line hover:border-field',
                    )}
                  >
                    <span aria-hidden className="flex size-11 shrink-0 items-center justify-center rounded-full bg-leaf text-sm font-bold text-deep">
                      {initials(r.name)}
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate font-semibold">{r.name}</span>
                      <span className="truncate text-sm text-ink-soft">
                        {m ? `${ROLE_LABEL[m.role]} · ` : ''}
                        {TYPE_LABEL[r.type]}
                      </span>
                    </span>
                    {!r.isActive ? (
                      <Chip>Hidden</Chip>
                    ) : m ? (
                      <Chip tone={m.onDuty ? 'good' : 'neutral'}>{m.onDuty ? 'On duty' : 'Off duty'}</Chip>
                    ) : !r.availabilityRules.length ? (
                      <Chip tone="bad">No hours</Chip>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      {current && <ResourceHours key={current.id} r={current} readOnly={!can} members={team.data?.members ?? []} />}
      <ResourceDialog open={adding} onClose={() => setAdding(false)} members={team.data?.members ?? []} onSaved={(id) => setPicked(id)} />
    </div>
  );
}

function ResourceHours({ r, readOnly, members }: { r: Resource; readOnly: boolean; members: Member[] }) {
  const qc = useQueryClient();
  const services = useServices();
  const [editing, setEditing] = useState(false);
  const [details, setDetails] = useState(false);
  const [week, setWeek] = useState(() => rulesToWeek(r.availabilityRules));
  const [error, setError] = useState<string>();
  const does = (services.data ?? []).filter((s) => r.resourceServices.some((x) => x.serviceId === s.id)).map((s) => s.name);
  const saved = rulesToWeek(r.availabilityRules);

  const save = useMutation({
    mutationFn: () => api(`/admin/resources/${r.id}/hours`, { method: 'PUT', body: hoursSchema.parse({ rules: weekToRules(week) }) }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['resources'] });
      setEditing(false);
    },
    onError: (e) => setError(errorMessage(e)),
  });

  return (
    <Card aria-labelledby="hours-title">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-3">
        <CardTitle id="hours-title">{r.name} · Working hours</CardTitle>
        {!readOnly && !editing && (
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={() => setDetails(true)}>
              Details
            </Button>
            <Button size="sm" onClick={() => setEditing(true)}>
              Edit hours
            </Button>
          </div>
        )}
      </div>
      <p className="mb-4 text-sm text-ink-soft">{does.length ? `Does: ${does.join(', ')}` : 'Not linked to any service yet. Tick them on the Services page.'}</p>
      {editing ? (
        <div className="flex flex-col gap-4">
          <HoursEditor value={week} onChange={setWeek} />
          <FormError>{error}</FormError>
          <div className="flex flex-wrap gap-3">
            <Button
              disabled={save.isPending}
              onClick={() => {
                const p = hoursProblem(week);
                setError(p ?? undefined);
                if (!p) save.mutate();
              }}
            >
              {save.isPending ? 'Saving…' : 'Save hours'}
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                setWeek(saved);
                setError(undefined);
                setEditing(false);
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <dl className="flex flex-col">
          {WEEKDAYS.map((d) => {
            const w = saved[d] ?? [];
            return (
              <div key={d} className="flex justify-between gap-4 border-t border-line-soft py-2.5 first:border-t-0">
                <dt className="font-medium">{WEEKDAY_LABEL[d]}</dt>
                <dd className={w.length ? 'font-medium' : 'text-ink-soft'}>{w.length ? w.map((x) => `${x.open} – ${x.close}`).join(', ') : 'Not working'}</dd>
              </div>
            );
          })}
        </dl>
      )}
      <ResourceDialog open={details} onClose={() => setDetails(false)} members={members} resource={r} />
    </Card>
  );
}

const resourceForm = z.object({
  name: z.string().trim().min(1, 'Enter a name').max(120),
  type: z.string(),
  userId: z.string(),
  isActive: z.boolean(),
});

function ResourceDialog({
  open,
  onClose,
  members,
  resource,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  members: Member[];
  resource?: Resource;
  onSaved?: (id: string) => void;
}) {
  const qc = useQueryClient();
  const { session } = useAuth();
  const types = TYPES_FOR[session?.tenant?.vertical ?? 'salon'] ?? ['staff'];
  const [error, setError] = useState<string>();
  const [note, setNote] = useState<string>();
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof resourceForm>>({
    resolver: formResolver(resourceForm),
    values: { name: resource?.name ?? '', type: resource?.type ?? types[0]!, userId: resource?.userId ?? '', isActive: resource?.isActive ?? true },
  });
  const close = () => {
    reset();
    setError(undefined);
    setNote(undefined);
    onClose();
  };

  const save = handleSubmit(async (v) => {
    setError(undefined);
    const fields = { name: v.name, userId: v.userId || null, isActive: v.isActive };
    try {
      if (resource) {
        await api(`/admin/resources/${resource.id}`, { method: 'PATCH', body: updateResourceSchema.parse(fields) });
      } else {
        const created = await api<{ id: string }>('/admin/resources', { method: 'POST', body: resourceSchema.parse({ ...fields, type: v.type }) });
        onSaved?.(created.id);
      }
      await qc.invalidateQueries({ queryKey: ['resources'] });
      close();
    } catch (e) {
      setError(errorMessage(e));
    }
  });

  const remove = useMutation({
    mutationFn: () => api<{ deleted: boolean; deactivated: boolean }>(`/admin/resources/${resource!.id}`, { method: 'DELETE' }),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: ['resources'] });
      if (r.deactivated) setNote('They have bookings, so we hid them from customers instead of deleting them.');
      else close();
    },
    onError: (e) => setError(errorMessage(e)),
  });

  return (
    <Dialog open={open} onClose={close} title={resource ? `Edit ${resource.name}` : 'Add someone customers can book'}>
      <form onSubmit={save} noValidate className="flex flex-col gap-4">
        <FormError>{error}</FormError>
        <Field label="Name" hint="Customers see this name when they book." error={errors.name?.message}>
          {(a) => <Input {...a} autoFocus {...register('name')} />}
        </Field>
        {!resource && types.length > 1 && (
          <Field label="What is it?">
            {(a) => (
              <Select {...a} {...register('type')}>
                {types.map((t) => (
                  <option key={t} value={t}>
                    {TYPE_LABEL[t]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <Field label="Their FrontDesk login (optional)" hint="Links their on-duty status to this calendar.">
          {(a) => (
            <Select {...a} {...register('userId')}>
              <option value="">Not linked</option>
              {members.map((m) => (
                <option key={m.id} value={m.user.id}>
                  {m.user.name ?? m.user.email}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {resource && <Checkbox label="Customers can book them" hint="Untick to hide them from the AI and the booking page." {...register('isActive')} />}
        {note && (
          <p role="status" className="text-sm font-medium text-deep">
            {note}
          </p>
        )}
        <DialogActions>
          {resource && (
            <Button variant="destructive-outline" className="mr-auto" disabled={remove.isPending} onClick={() => remove.mutate()}>
              <Trash2 strokeWidth={2} aria-hidden /> {remove.isPending ? 'Removing…' : 'Remove'}
            </Button>
          )}
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? 'Saving…' : resource ? 'Save' : 'Add'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

// ── Logins ──

function TeamLogins() {
  const qc = useQueryClient();
  const { session } = useAuth();
  const can = useCan();
  const team = useTeam();
  const [error, setError] = useState<string>();
  const [removing, setRemoving] = useState<Member | null>(null);
  const isOwner = session?.tenant?.role === 'owner';
  const refresh = () => qc.invalidateQueries({ queryKey: ['team'] });

  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: z.infer<typeof updateMemberSchema> }) =>
      api(`/admin/team/${id}`, { method: 'PATCH', body: updateMemberSchema.parse(body) }),
    onSuccess: refresh,
    onError: (e) => setError(errorMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/admin/team/${id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      setRemoving(null);
      await refresh();
    },
    onError: (e) => {
      setRemoving(null);
      setError(e instanceof ApiError && e.code === 'LAST_OWNER' ? 'You can’t remove the last owner.' : errorMessage(e));
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/admin/team/invites/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
    onError: (e) => setError(errorMessage(e)),
  });

  return (
    <Card>
      <CardHeader title="Team logins" />
      <FormError>{error}</FormError>
      {team.isPending ? (
        <Skeleton rows={2} />
      ) : team.isError ? (
        <ErrorState error={team.error} retry={() => void team.refetch()} />
      ) : (
        <ul className="flex flex-col">
          {team.data.members.map((m) => {
            const me = m.user.id === session?.user.id;
            const canDuty = me || can('inviteUsers');
            return (
              <li key={m.id} className="flex flex-wrap items-center gap-3 border-t border-line-soft py-3 first:border-t-0">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-semibold">
                    {m.user.name ?? m.user.email}
                    {me && <span className="font-normal text-ink-soft"> (you)</span>}
                  </span>
                  <span className="truncate text-sm text-ink-soft">{m.user.email}</span>
                </span>
                {isOwner && !me ? (
                  <label className="flex items-center gap-2">
                    <span className="sr-only">Role for {m.user.name ?? m.user.email}</span>
                    <Select
                      className="min-h-11 w-auto"
                      value={m.role}
                      disabled={update.isPending}
                      onChange={(e) => update.mutate({ id: m.id, body: { role: e.target.value as Member['role'] } })}
                    >
                      {(['owner', 'manager', 'staff'] as const).map((r) => (
                        <option key={r} value={r}>
                          {ROLE_LABEL[r]}
                        </option>
                      ))}
                    </Select>
                  </label>
                ) : (
                  <Chip tone="outline">{ROLE_LABEL[m.role]}</Chip>
                )}
                <Checkbox
                  className="py-0"
                  label="On duty"
                  checked={m.onDuty}
                  disabled={!canDuty || update.isPending}
                  onChange={(e) => update.mutate({ id: m.id, body: { onDuty: e.target.checked } })}
                />
                {can('inviteUsers') && !me && (
                  <Button variant="ghost" size="icon" aria-label={`Remove ${m.user.name ?? m.user.email}`} onClick={() => setRemoving(m)}>
                    <Trash2 strokeWidth={2} aria-hidden />
                  </Button>
                )}
              </li>
            );
          })}
          {team.data.invites.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center gap-3 border-t border-line-soft py-3">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-semibold">{i.email}</span>
                <span className="text-sm text-ink-soft">Invited as {ROLE_LABEL[i.role]?.toLowerCase()} · not joined yet</span>
              </span>
              <Chip>Invited</Chip>
              {can('inviteUsers') && (
                <Button variant="ghost" size="sm" disabled={revoke.isPending} onClick={() => revoke.mutate(i.id)}>
                  Cancel invite
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <Dialog
        open={!!removing}
        onClose={() => setRemoving(null)}
        title="Remove from the team?"
        description={`${removing?.user.name ?? removing?.user.email ?? ''} will be signed out straight away and can’t sign in to this business again unless you invite them.`}
      >
        <DialogActions>
          <Button variant="secondary" onClick={() => setRemoving(null)}>
            Keep them
          </Button>
          <Button variant="destructive" disabled={remove.isPending} onClick={() => removing && remove.mutate(removing.id)}>
            {remove.isPending ? 'Removing…' : 'Remove'}
          </Button>
        </DialogActions>
      </Dialog>
    </Card>
  );
}

function InviteDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const { session } = useAuth();
  const [error, setError] = useState<string>();
  const [link, setLink] = useState<string>();
  const [copied, setCopied] = useState(false);
  const roles = session?.tenant?.role === 'owner' ? (['staff', 'manager', 'owner'] as const) : (['staff'] as const);
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof inviteSchema>>({ resolver: formResolver(inviteSchema), defaultValues: { email: '', role: 'staff' } });
  const close = () => {
    reset();
    setLink(undefined);
    setError(undefined);
    setCopied(false);
    onClose();
  };
  const send = handleSubmit(async (v) => {
    setError(undefined);
    try {
      const r = await api<{ inviteUrl: string }>('/admin/team', { method: 'POST', body: v });
      setLink(r.inviteUrl);
      await qc.invalidateQueries({ queryKey: ['team'] });
    } catch (e) {
      setError(e instanceof ApiError && e.code === 'SEAT_LIMIT' ? e.message : errorMessage(e));
    }
  });

  return (
    <Dialog open={open} onClose={close} title="Invite a team member" description={link ? undefined : 'They get their own login. Send them the link we make.'}>
      {link ? (
        <div className="flex flex-col gap-4">
          <p className="text-base">Send this link to them on WhatsApp or by email. It works once and expires in a few days.</p>
          <Field label="Invite link">{(a) => <Input {...a} readOnly value={link} onFocus={(e) => e.currentTarget.select()} />}</Field>
          <DialogActions>
            <Button
              variant="secondary"
              onClick={() => {
                void navigator.clipboard.writeText(link).then(() => setCopied(true));
              }}
            >
              <Copy strokeWidth={2} aria-hidden /> {copied ? 'Copied' : 'Copy link'}
            </Button>
            <Button onClick={close}>Done</Button>
          </DialogActions>
        </div>
      ) : (
        <form onSubmit={send} noValidate className="flex flex-col gap-4">
          <FormError>{error}</FormError>
          <Field label="Email" error={errors.email?.message}>
            {(a) => <Input {...a} type="email" autoComplete="off" autoFocus {...register('email')} />}
          </Field>
          <Field label="Role" hint="Staff use the inbox, calendar and queue. Managers can also change services and invite staff.">
            {(a) => (
              <Select {...a} {...register('role')}>
                {roles.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABEL[r]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <DialogActions>
            <Button variant="secondary" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? 'Making link…' : 'Make invite link'}
            </Button>
          </DialogActions>
        </form>
      )}
    </Dialog>
  );
}

// ── Time off and closures ──

function TimeOff() {
  const qc = useQueryClient();
  const can = useCan()('manageCatalog');
  const tenant = useTenant();
  const tz = tenant.data?.timezone ?? 'Africa/Lagos';
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string>();
  const list = useQuery({
    queryKey: ['blackouts'],
    queryFn: () => api<Blackout[]>(`/admin/blackouts?from=${encodeURIComponent(new Date().toISOString())}`),
  });
  const del = useMutation({
    mutationFn: (id: string) => api(`/admin/blackouts/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['blackouts'] }),
    onError: (e) => setError(errorMessage(e)),
  });

  return (
    <Card>
      <CardHeader
        title="Time off and closures"
        action={
          can && (
            <Button variant="secondary" size="sm" onClick={() => setAdding(true)}>
              <Plus strokeWidth={2} aria-hidden /> Add time off
            </Button>
          )
        }
      />
      <FormError>{error}</FormError>
      {list.isPending ? (
        <Skeleton rows={2} />
      ) : list.isError ? (
        <ErrorState error={list.error} retry={() => void list.refetch()} />
      ) : !list.data.length ? (
        <Empty icon={CalendarOff} title="Nothing coming up">
          Add holidays and leave here. Nobody can book during them.
        </Empty>
      ) : (
        <ul className="flex flex-col">
          {list.data.map((b) => (
            <li key={b.id} className="flex items-center gap-3 border-t border-line-soft py-2.5 first:border-t-0">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-semibold">
                  {b.resource?.name ?? 'Whole business'}
                  {b.reason ? ` · ${b.reason}` : ''}
                </span>
                <span className="text-sm text-ink-soft">{dayRange(b.startsAt, new Date(new Date(b.endsAt).getTime() - 1).toISOString(), tz)}</span>
              </span>
              {can && (
                <Button variant="ghost" size="icon" aria-label={`Delete time off: ${b.resource?.name ?? 'whole business'}`} disabled={del.isPending} onClick={() => del.mutate(b.id)}>
                  <Trash2 strokeWidth={2} aria-hidden />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <TimeOffDialog open={adding} onClose={() => setAdding(false)} tz={tz} />
    </Card>
  );
}

const timeOffForm = z
  .object({
    resourceId: z.string(),
    from: z.string().min(1, 'Choose the first day'),
    to: z.string().min(1, 'Choose the last day'),
    reason: z.string().trim().max(200),
  })
  .refine((v) => !v.from || !v.to || v.to >= v.from, { path: ['to'], message: 'The last day can’t be before the first day' });

function TimeOffDialog({ open, onClose, tz }: { open: boolean; onClose: () => void; tz: string }) {
  const qc = useQueryClient();
  const resources = useResources();
  const { session } = useAuth();
  const hotel = session?.tenant?.vertical === 'hotel';
  const [error, setError] = useState<string>();
  const today = isoDay(new Date(), tz);
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof timeOffForm>>({ resolver: formResolver(timeOffForm), defaultValues: { resourceId: '', from: today, to: today, reason: '' } });
  const close = () => {
    reset();
    setError(undefined);
    onClose();
  };
  const save = handleSubmit(async (v) => {
    setError(undefined);
    // Whole days in the business's time zone: from the start of the first day to midnight after the last.
    const next = new Date(`${v.to}T12:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    try {
      await api('/admin/blackouts', {
        method: 'POST',
        body: blackoutSchema.parse({
          resourceId: v.resourceId || null,
          startsAt: zonedIso(v.from, '00:00', tz),
          endsAt: zonedIso(next.toISOString().slice(0, 10), '00:00', tz),
          reason: v.reason || null,
        }),
      });
      await qc.invalidateQueries({ queryKey: ['blackouts'] });
      close();
    } catch (e) {
      setError(errorMessage(e));
    }
  });

  return (
    <Dialog open={open} onClose={close} title="Add time off" description="Nobody can book during these days. Existing bookings stay as they are.">
      <form onSubmit={save} noValidate className="flex flex-col gap-4">
        <FormError>{error}</FormError>
        <Field label="Who">
          {(a) => (
            <Select {...a} {...register('resourceId')}>
              <option value="">{hotel ? 'Whole hotel' : 'Whole business'}</option>
              {(resources.data ?? [])
                .filter((r) => r.isActive)
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
            </Select>
          )}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="First day" error={errors.from?.message}>
            {(a) => <Input {...a} type="date" min={today} {...register('from')} />}
          </Field>
          <Field label="Last day" error={errors.to?.message}>
            {(a) => <Input {...a} type="date" min={today} {...register('to')} />}
          </Field>
        </div>
        <Field label="Reason (optional)" hint="For example, Annual leave or Boxing Day" error={errors.reason?.message}>
          {(a) => <Input {...a} {...register('reason')} />}
        </Field>
        <DialogActions>
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? 'Saving…' : 'Add time off'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
