'use client';
import { useQueryClient } from '@tanstack/react-query';
import { BedDouble, Plus, Scissors, Trash2 } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import {
  koboToNaira,
  nairaToKobo,
  ratePlanSchema,
  resourceSchema,
  serviceSchema,
  updateRatePlanSchema,
  updateResourceSchema,
  updateServiceSchema,
} from '@p3/shared';
import { PageHeader } from '@/components/brand';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { Dialog, DialogActions } from '@/components/ui/dialog';
import { Checkbox, Field, FormError, Input, Textarea } from '@/components/ui/field';
import { Empty, ErrorState, Skeleton } from '@/components/ui/states';
import { api, errorMessage } from '@/lib/api';
import { useAuth, useCan } from '@/lib/auth';
import { naira } from '@/lib/format';
import { useResources, useServices, type RatePlan, type Resource } from '@/lib/queries';
import type { Service } from '@/lib/types';
import { cn } from '@/lib/utils';
import { formResolver } from '@/lib/zod-messages';

/** "3 h + 15 min" style: how long it takes, then clean-up time. */
function duration(min: number, buffer = 0) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  const main = [h ? `${h} h` : '', m ? `${m} min` : ''].filter(Boolean).join(' ') || '0 min';
  return buffer ? `${main} + ${buffer} min` : main;
}

const num = (msg: string) => z.number({ invalid_type_error: msg });

/** The selected row lives in the URL (?id=…, or ?id=new) so it survives reloads and works with Back. */
function useSelected() {
  const params = useSearchParams();
  const router = useRouter();
  const id = params.get('id');
  const select = (next: string | null) => router.replace(next ? `/dashboard/catalog?id=${next}` : '/dashboard/catalog', { scroll: false });
  return [id, select] as const;
}

export default function CatalogPage() {
  return (
    <Suspense>
      <Catalog />
    </Suspense>
  );
}

function Catalog() {
  const { session } = useAuth();
  return session?.tenant?.vertical === 'hotel' ? <RoomTypes /> : <Services />;
}

// ── Services (salons, clinics, other businesses) ──

type ServiceRow = Service & { resourceServices?: { resourceId: string }[] };

function Services() {
  const can = useCan()('manageCatalog');
  const services = useServices();
  const resources = useResources();
  const [id, select] = useSelected();
  const list = (services.data ?? []) as ServiceRow[];
  const people = (resources.data ?? []).filter((r) => r.type !== 'room_category' && r.isActive);
  const nameOf = new Map(people.map((r) => [r.id, r.name]));
  const current = id && id !== 'new' ? list.find((s) => s.id === id) : undefined;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Services"
        description="The AI only quotes prices and times from this list."
        actions={
          can && (
            <Button onClick={() => select('new')}>
              <Plus strokeWidth={2} aria-hidden /> Add service
            </Button>
          )
        }
      />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-[minmax(0,1fr)_400px]">
        <Card className="p-0 sm:p-0">
          {services.isPending ? (
            <Skeleton className="p-5" rows={6} />
          ) : services.isError ? (
            <ErrorState className="px-5" error={services.error} retry={() => void services.refetch()} />
          ) : !list.length ? (
            <Empty className="px-5" icon={Scissors} title="No services yet" action={can && <Button onClick={() => select('new')}>Add your first service</Button>}>
              Add what you offer, with prices and times. Customers can only book what is on this list.
            </Empty>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-left text-base">
                <caption className="sr-only">Your services. Choose one to edit it.</caption>
                <thead>
                  <tr className="text-sm font-semibold tracking-[0.06em] text-ink-soft uppercase">
                    <th scope="col" className="px-5 py-3.5 font-semibold">Service</th>
                    <th scope="col" className="px-3 py-3.5 font-semibold">Price</th>
                    <th scope="col" className="px-3 py-3.5 font-semibold">Time</th>
                    <th scope="col" className="px-3 py-3.5 font-semibold">Done by</th>
                    <th scope="col" className="px-5 py-3.5 font-semibold">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((s) => {
                    const by = (s.resourceServices ?? []).map((x) => nameOf.get(x.resourceId)).filter(Boolean);
                    return (
                      <tr key={s.id} className={cn('border-t border-line-soft', s.id === id && 'bg-page')}>
                        <th scope="row" className="px-5 py-3 font-normal">
                          <button
                            type="button"
                            onClick={() => select(s.id)}
                            aria-current={s.id === id ? 'true' : undefined}
                            className="flex min-h-11 flex-col items-start justify-center text-left hover:underline"
                          >
                            <span className="font-semibold">{s.name}</span>
                            {s.category && <span className="text-sm text-ink-soft">{s.category}</span>}
                          </button>
                        </th>
                        <td className="px-3 py-3 whitespace-nowrap">{naira(s.priceKobo)}</td>
                        <td className="px-3 py-3 whitespace-nowrap">{duration(s.durationMinutes, s.bufferMinutes)}</td>
                        <td className="px-3 py-3">{by.length ? by.join(', ') : <span className="text-ink-soft">Anyone</span>}</td>
                        <td className="px-5 py-3">
                          <Chip tone={s.isActive ? 'good' : 'neutral'}>{s.isActive ? 'Active' : 'Hidden from AI'}</Chip>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        {id && (id === 'new' || current) && (
          <ServiceForm key={id} service={current} people={people} readOnly={!can} onDone={(next) => select(next)} />
        )}
      </div>
    </div>
  );
}

const serviceForm = z.object({
  name: z.string().trim().min(2, 'Enter the service name').max(120),
  price: num('Enter a price').min(0, 'Price can’t be negative').max(10_000_000),
  category: z.string().trim().max(60),
  minutes: num('Enter how long it takes').int('Use whole minutes').min(5, 'At least 5 minutes').max(1440),
  buffer: num('Enter clean-up minutes, or 0').int('Use whole minutes').min(0).max(240),
  description: z.string().max(1000),
  isActive: z.boolean(),
  people: z.array(z.string()),
});
type ServiceForm = z.infer<typeof serviceForm>;

function ServiceForm({
  service,
  people,
  readOnly,
  onDone,
}: {
  service?: ServiceRow;
  people: Resource[];
  readOnly: boolean;
  onDone: (id: string | null) => void;
}) {
  const qc = useQueryClient();
  const [error, setError] = useState<string>();
  const [note, setNote] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  const [removing, setRemoving] = useState(false);
  const doneBy = (service?.resourceServices ?? []).map((x) => x.resourceId);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting, isDirty },
  } = useForm<ServiceForm>({
    resolver: formResolver(serviceForm),
    defaultValues: {
      name: service?.name ?? '',
      price: service ? koboToNaira(service.priceKobo) : NaN,
      category: service?.category ?? '',
      minutes: service?.durationMinutes ?? 60,
      buffer: service?.bufferMinutes ?? 0,
      description: service?.description ?? '',
      isActive: service?.isActive ?? true,
      people: doneBy,
    },
  });

  const save = handleSubmit(async (v) => {
    setError(undefined);
    setNote(undefined);
    const fields = {
      name: v.name,
      priceKobo: nairaToKobo(v.price),
      category: v.category || null,
      durationMinutes: v.minutes,
      bufferMinutes: v.buffer,
      description: v.description || null,
      isActive: v.isActive,
    };
    try {
      const saved = service
        ? await api<{ id: string }>(`/admin/services/${service.id}`, { method: 'PATCH', body: updateServiceSchema.parse(fields) })
        : await api<{ id: string }>('/admin/services', { method: 'POST', body: serviceSchema.parse(fields) });
      // "Who can do it" is stored on each staff member, so update only the people whose list changed.
      const changed = people.filter((p) => v.people.includes(p.id) !== doneBy.includes(p.id));
      for (const p of changed) {
        const ids = p.resourceServices.map((x) => x.serviceId).filter((sid) => sid !== saved.id);
        if (v.people.includes(p.id)) ids.push(saved.id);
        await api(`/admin/resources/${p.id}`, { method: 'PATCH', body: updateResourceSchema.parse({ serviceIds: ids }) });
      }
      await Promise.all([qc.invalidateQueries({ queryKey: ['services'] }), qc.invalidateQueries({ queryKey: ['resources'] })]);
      if (service) setNote('Saved.');
      else onDone(saved.id);
    } catch (e) {
      setError(errorMessage(e));
    }
  });

  const remove = async () => {
    if (!service) return;
    setRemoving(true);
    setError(undefined);
    try {
      const r = await api<{ deleted: boolean; deactivated: boolean }>(`/admin/services/${service.id}`, { method: 'DELETE' });
      await Promise.all([qc.invalidateQueries({ queryKey: ['services'] }), qc.invalidateQueries({ queryKey: ['resources'] })]);
      setConfirm(false);
      if (r.deactivated) setNote('This service has bookings, so we hid it from the AI instead of deleting it.');
      else onDone(null);
    } catch (e) {
      setError(errorMessage(e));
      setConfirm(false);
    } finally {
      setRemoving(false);
    }
  };

  return (
    <Card className="xl:sticky xl:top-6">
      <form onSubmit={save} noValidate className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3">
          <CardTitle>{service ? (readOnly ? 'Service' : 'Edit service') : 'New service'}</CardTitle>
          <Button variant="ghost" size="sm" onClick={() => onDone(null)}>
            Close
          </Button>
        </div>
        <FormError>{error}</FormError>
        <fieldset disabled={readOnly || isSubmitting} className="flex flex-col gap-4">
          <Field label="Name" error={errors.name?.message}>
            {(a) => <Input {...a} autoFocus={!service} {...register('name')} />}
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Price (₦)" error={errors.price?.message}>
              {(a) => <Input {...a} type="number" inputMode="numeric" min={0} {...register('price', { valueAsNumber: true })} />}
            </Field>
            <Field label="Category" hint="For example, Hair" error={errors.category?.message}>
              {(a) => <Input {...a} {...register('category')} />}
            </Field>
            <Field label="Duration (min)" error={errors.minutes?.message}>
              {(a) => <Input {...a} type="number" inputMode="numeric" min={5} step={5} {...register('minutes', { valueAsNumber: true })} />}
            </Field>
            <Field label="Clean-up after (min)" error={errors.buffer?.message}>
              {(a) => <Input {...a} type="number" inputMode="numeric" min={0} step={5} {...register('buffer', { valueAsNumber: true })} />}
            </Field>
          </div>
          <fieldset className="flex flex-col gap-1">
            <legend className="mb-1 text-sm font-semibold">Who can do it</legend>
            {people.length ? (
              <div className="flex flex-wrap gap-x-5">
                {people.map((p) => (
                  <Checkbox key={p.id} label={p.name} value={p.id} {...register('people')} />
                ))}
              </div>
            ) : (
              <p className="text-sm text-ink-soft">Add your team on the Staff page first. Until then, anyone can be booked.</p>
            )}
          </fieldset>
          <Field label="Description the AI can share" error={errors.description?.message}>
            {(a) => <Textarea {...a} rows={3} {...register('description')} />}
          </Field>
          <Checkbox label="Show to customers" hint="Untick to hide it from the AI and the booking page." {...register('isActive')} />
        </fieldset>
        {note && (
          <p role="status" className="text-sm font-medium text-deep">
            {note}
          </p>
        )}
        {!readOnly && (
          <div className="flex flex-wrap gap-3">
            <Button type="submit" disabled={isSubmitting || (!!service && !isDirty)}>
              {isSubmitting ? 'Saving…' : service ? 'Save' : 'Add service'}
            </Button>
            {service && (
              <Button variant="destructive-outline" onClick={() => setConfirm(true)}>
                <Trash2 strokeWidth={2} aria-hidden /> Delete
              </Button>
            )}
          </div>
        )}
      </form>
      <Dialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Delete this service?"
        description={`${service?.name ?? ''} will be removed. If it has bookings, we hide it from the AI instead so your records stay complete.`}
      >
        <DialogActions>
          <Button variant="secondary" onClick={() => setConfirm(false)}>
            Keep it
          </Button>
          <Button variant="destructive" disabled={removing} onClick={() => void remove()}>
            {removing ? 'Deleting…' : 'Delete service'}
          </Button>
        </DialogActions>
      </Dialog>
    </Card>
  );
}

// ── Room types (hotels) ──

function RoomTypes() {
  const can = useCan()('manageCatalog');
  const resources = useResources();
  const [id, select] = useSelected();
  const rooms = (resources.data ?? []).filter((r) => r.type === 'room_category');
  const current = id && id !== 'new' ? rooms.find((r) => r.id === id) : undefined;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Room types"
        description="The AI only quotes these nightly rates."
        actions={
          can && (
            <Button onClick={() => select('new')}>
              <Plus strokeWidth={2} aria-hidden /> Add room type
            </Button>
          )
        }
      />
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 xl:grid-cols-[minmax(0,1fr)_440px]">
        <Card className="p-0 sm:p-0">
          {resources.isPending ? (
            <Skeleton className="p-5" rows={4} />
          ) : resources.isError ? (
            <ErrorState className="px-5" error={resources.error} retry={() => void resources.refetch()} />
          ) : !rooms.length ? (
            <Empty className="px-5" icon={BedDouble} title="No room types yet" action={can && <Button onClick={() => select('new')}>Add your first room type</Button>}>
              Add each kind of room guests can book, with how many you have and the nightly rate.
            </Empty>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[600px] text-left text-base">
                <caption className="sr-only">Your room types. Choose one to edit it.</caption>
                <thead>
                  <tr className="text-sm font-semibold tracking-[0.06em] text-ink-soft uppercase">
                    <th scope="col" className="px-5 py-3.5 font-semibold">Room type</th>
                    <th scope="col" className="px-3 py-3.5 font-semibold">Rooms</th>
                    <th scope="col" className="px-3 py-3.5 font-semibold">Guests</th>
                    <th scope="col" className="px-3 py-3.5 font-semibold">From</th>
                    <th scope="col" className="px-5 py-3.5 font-semibold">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rooms.map((r) => {
                    const low = r.ratePlans.length ? Math.min(...r.ratePlans.map((p) => p.nightlyPriceKobo)) : null;
                    return (
                      <tr key={r.id} className={cn('border-t border-line-soft', r.id === id && 'bg-page')}>
                        <th scope="row" className="px-5 py-3 font-normal">
                          <button
                            type="button"
                            onClick={() => select(r.id)}
                            aria-current={r.id === id ? 'true' : undefined}
                            className="flex min-h-11 flex-col items-start justify-center text-left hover:underline"
                          >
                            <span className="font-semibold">{r.name}</span>
                            <span className="text-sm text-ink-soft">
                              {r.ratePlans.length} {r.ratePlans.length === 1 ? 'rate' : 'rates'}
                            </span>
                          </button>
                        </th>
                        <td className="px-3 py-3">{r.totalUnits ?? 0}</td>
                        <td className="px-3 py-3">{r.capacity ?? '—'}</td>
                        <td className="px-3 py-3 whitespace-nowrap">{low == null ? <span className="text-danger">No rate yet</span> : `${naira(low)} / night`}</td>
                        <td className="px-5 py-3">
                          <Chip tone={r.isActive ? 'good' : 'neutral'}>{r.isActive ? 'Active' : 'Hidden from AI'}</Chip>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        {id && (id === 'new' || current) && (
          <div className="flex flex-col gap-6 xl:sticky xl:top-6">
            <RoomForm key={id} room={current} readOnly={!can} onDone={(next) => select(next)} />
            {current && <RatePlans room={current} readOnly={!can} />}
          </div>
        )}
      </div>
    </div>
  );
}

const roomForm = z.object({
  name: z.string().trim().min(1, 'Enter the room type').max(120),
  rooms: num('Enter how many rooms').int('Use a whole number').min(0).max(10_000),
  guests: num('Enter the most guests').int('Use a whole number').min(1, 'At least 1 guest').max(100),
  description: z.string().max(1000),
  isActive: z.boolean(),
  price: z.number().optional(),
});
type RoomForm = z.infer<typeof roomForm>;

function RoomForm({ room, readOnly, onDone }: { room?: Resource; readOnly: boolean; onDone: (id: string | null) => void }) {
  const qc = useQueryClient();
  const [error, setError] = useState<string>();
  const [note, setNote] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  const [removing, setRemoving] = useState(false);
  const {
    register,
    handleSubmit,
    setError: setFieldError,
    formState: { errors, isSubmitting, isDirty },
  } = useForm<RoomForm>({
    resolver: formResolver(roomForm),
    defaultValues: {
      name: room?.name ?? '',
      rooms: room?.totalUnits ?? 1,
      guests: room?.capacity ?? 2,
      description: room?.description ?? '',
      isActive: room?.isActive ?? true,
      price: NaN,
    },
  });

  const save = handleSubmit(async (v) => {
    setError(undefined);
    setNote(undefined);
    const fields = { name: v.name, totalUnits: v.rooms, capacity: v.guests, description: v.description || null, isActive: v.isActive };
    try {
      if (room) {
        await api(`/admin/resources/${room.id}`, { method: 'PATCH', body: updateResourceSchema.parse(fields) });
        await qc.invalidateQueries({ queryKey: ['resources'] });
        setNote('Saved.');
        return;
      }
      // A new room type needs a nightly rate, or the AI can't quote it.
      if (v.price == null || Number.isNaN(v.price) || v.price <= 0) {
        setFieldError('price', { message: 'Enter the nightly rate' });
        return;
      }
      const created = await api<{ id: string }>('/admin/resources', { method: 'POST', body: resourceSchema.parse({ type: 'room_category', ...fields }) });
      await api('/admin/rate-plans', {
        method: 'POST',
        body: ratePlanSchema.parse({ resourceId: created.id, name: 'Standard rate', nightlyPriceKobo: nairaToKobo(v.price) }),
      });
      await qc.invalidateQueries({ queryKey: ['resources'] });
      onDone(created.id);
    } catch (e) {
      setError(errorMessage(e));
    }
  });

  const remove = async () => {
    if (!room) return;
    setRemoving(true);
    setError(undefined);
    try {
      const r = await api<{ deleted: boolean; deactivated: boolean }>(`/admin/resources/${room.id}`, { method: 'DELETE' });
      await qc.invalidateQueries({ queryKey: ['resources'] });
      setConfirm(false);
      if (r.deactivated) setNote('This room type has bookings, so we hid it from the AI instead of deleting it.');
      else onDone(null);
    } catch (e) {
      setError(errorMessage(e));
      setConfirm(false);
    } finally {
      setRemoving(false);
    }
  };

  return (
    <Card>
      <form onSubmit={save} noValidate className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-3">
          <CardTitle>{room ? (readOnly ? 'Room type' : 'Edit room type') : 'New room type'}</CardTitle>
          <Button variant="ghost" size="sm" onClick={() => onDone(null)}>
            Close
          </Button>
        </div>
        <FormError>{error}</FormError>
        <fieldset disabled={readOnly || isSubmitting} className="flex flex-col gap-4">
          <Field label="Name" hint="For example, Deluxe double" error={errors.name?.message}>
            {(a) => <Input {...a} autoFocus={!room} {...register('name')} />}
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Number of rooms" error={errors.rooms?.message}>
              {(a) => <Input {...a} type="number" inputMode="numeric" min={0} {...register('rooms', { valueAsNumber: true })} />}
            </Field>
            <Field label="Most guests" error={errors.guests?.message}>
              {(a) => <Input {...a} type="number" inputMode="numeric" min={1} {...register('guests', { valueAsNumber: true })} />}
            </Field>
            {!room && (
              <Field label="Nightly rate (₦)" className="col-span-2" error={errors.price?.message}>
                {(a) => <Input {...a} type="number" inputMode="numeric" min={0} {...register('price', { valueAsNumber: true })} />}
              </Field>
            )}
          </div>
          <Field label="Description the AI can share" error={errors.description?.message}>
            {(a) => <Textarea {...a} rows={3} {...register('description')} />}
          </Field>
          <Checkbox label="Show to guests" hint="Untick to hide it from the AI and the booking page." {...register('isActive')} />
        </fieldset>
        {note && (
          <p role="status" className="text-sm font-medium text-deep">
            {note}
          </p>
        )}
        {!readOnly && (
          <div className="flex flex-wrap gap-3">
            <Button type="submit" disabled={isSubmitting || (!!room && !isDirty)}>
              {isSubmitting ? 'Saving…' : room ? 'Save' : 'Add room type'}
            </Button>
            {room && (
              <Button variant="destructive-outline" onClick={() => setConfirm(true)}>
                <Trash2 strokeWidth={2} aria-hidden /> Delete
              </Button>
            )}
          </div>
        )}
      </form>
      <Dialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Delete this room type?"
        description={`${room?.name ?? ''} and its rates will be removed. If it has bookings, we hide it from the AI instead.`}
      >
        <DialogActions>
          <Button variant="secondary" onClick={() => setConfirm(false)}>
            Keep it
          </Button>
          <Button variant="destructive" disabled={removing} onClick={() => void remove()}>
            {removing ? 'Deleting…' : 'Delete room type'}
          </Button>
        </DialogActions>
      </Dialog>
    </Card>
  );
}

const DAYS = [
  [1, 'Mon'],
  [2, 'Tue'],
  [3, 'Wed'],
  [4, 'Thu'],
  [5, 'Fri'],
  [6, 'Sat'],
  [7, 'Sun'],
] as const;

function planWhen(p: RatePlan) {
  const days = p.weekdays.length && p.weekdays.length < 7 ? DAYS.filter(([n]) => p.weekdays.includes(n)).map(([, l]) => l).join(', ') : 'Every night';
  const dates = p.validFrom || p.validTo ? ` · ${p.validFrom ?? '…'} to ${p.validTo ?? '…'}` : '';
  return days + dates;
}

function RatePlans({ room, readOnly }: { room: Resource; readOnly: boolean }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState<RatePlan | 'new' | null>(null);
  const [error, setError] = useState<string>();
  const plans = [...room.ratePlans].sort((a, b) => b.priority - a.priority);

  const del = async (p: RatePlan) => {
    setError(undefined);
    try {
      await api(`/admin/rate-plans/${p.id}`, { method: 'DELETE' });
      await qc.invalidateQueries({ queryKey: ['resources'] });
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <Card>
      <div className="mb-3 flex items-center justify-between gap-3">
        <CardTitle>Nightly rates</CardTitle>
        {!readOnly && editing === null && (
          <Button variant="secondary" size="sm" onClick={() => setEditing('new')}>
            <Plus strokeWidth={2} aria-hidden /> Add rate
          </Button>
        )}
      </div>
      <p className="mb-3 text-sm text-ink-soft">When rates overlap, the one with the highest priority sets the price for that night.</p>
      <FormError>{error}</FormError>
      {plans.length ? (
        <ul className="flex flex-col">
          {plans.map((p) =>
            editing !== 'new' && editing?.id === p.id ? (
              <li key={p.id} className="border-t border-line-soft py-3">
                <RatePlanForm room={room} plan={p} onDone={() => setEditing(null)} />
              </li>
            ) : (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-line-soft py-2.5">
                <span className="flex flex-col">
                  <span className="font-semibold">
                    {p.name} · {naira(p.nightlyPriceKobo)}
                  </span>
                  <span className="text-sm text-ink-soft">
                    {planWhen(p)} · priority {p.priority}
                  </span>
                </span>
                {!readOnly && (
                  <span className="flex gap-1">
                    <Button variant="ghost" size="sm" onClick={() => setEditing(p)} aria-label={`Edit ${p.name}`}>
                      Edit
                    </Button>
                    <Button variant="ghost" size="icon" onClick={() => void del(p)} aria-label={`Delete ${p.name}`}>
                      <Trash2 strokeWidth={2} aria-hidden />
                    </Button>
                  </span>
                )}
              </li>
            ),
          )}
        </ul>
      ) : (
        <p className="text-base text-danger">No rate yet. Guests can’t book this room type until you add one.</p>
      )}
      {editing === 'new' && (
        <div className="mt-2 border-t border-line-soft pt-3">
          <RatePlanForm room={room} onDone={() => setEditing(null)} />
        </div>
      )}
    </Card>
  );
}

const planForm = z
  .object({
    name: z.string().trim().min(1, 'Name this rate, for example Weekend').max(80),
    price: num('Enter the nightly rate').min(0).max(10_000_000),
    weekdays: z.array(z.string()),
    validFrom: z.string(),
    validTo: z.string(),
    priority: num('Enter a number from 0 to 100').int().min(0).max(100),
  })
  .refine((v) => !v.validFrom || !v.validTo || v.validFrom <= v.validTo, { path: ['validTo'], message: 'The end date must be after the start date' });
type PlanForm = z.infer<typeof planForm>;

function RatePlanForm({ room, plan, onDone }: { room: Resource; plan?: RatePlan; onDone: () => void }) {
  const qc = useQueryClient();
  const [error, setError] = useState<string>();
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<PlanForm>({
    resolver: formResolver(planForm),
    defaultValues: {
      name: plan?.name ?? '',
      price: plan ? koboToNaira(plan.nightlyPriceKobo) : NaN,
      weekdays: (plan?.weekdays ?? []).map(String),
      validFrom: plan?.validFrom?.slice(0, 10) ?? '',
      validTo: plan?.validTo?.slice(0, 10) ?? '',
      priority: plan?.priority ?? (room.ratePlans.length ? 10 : 0),
    },
  });

  const save = handleSubmit(async (v) => {
    setError(undefined);
    const fields = {
      resourceId: room.id,
      name: v.name,
      nightlyPriceKobo: nairaToKobo(v.price),
      weekdays: v.weekdays.map(Number).sort(),
      validFrom: v.validFrom || null,
      validTo: v.validTo || null,
      priority: v.priority,
    };
    try {
      if (plan) await api(`/admin/rate-plans/${plan.id}`, { method: 'PATCH', body: updateRatePlanSchema.parse(fields) });
      else await api('/admin/rate-plans', { method: 'POST', body: ratePlanSchema.parse(fields) });
      await qc.invalidateQueries({ queryKey: ['resources'] });
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    }
  });

  return (
    <form onSubmit={save} noValidate className="flex flex-col gap-3" aria-label={plan ? `Edit ${plan.name}` : 'New rate'}>
      <FormError>{error}</FormError>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Rate name" error={errors.name?.message}>
          {(a) => <Input {...a} autoFocus {...register('name')} />}
        </Field>
        <Field label="Per night (₦)" error={errors.price?.message}>
          {(a) => <Input {...a} type="number" inputMode="numeric" min={0} {...register('price', { valueAsNumber: true })} />}
        </Field>
      </div>
      <fieldset>
        <legend className="mb-1 text-sm font-semibold">Nights it applies to</legend>
        <p className="mb-1 text-sm text-ink-soft">Leave all unticked for every night.</p>
        <div className="flex flex-wrap gap-x-4">
          {DAYS.map(([n, l]) => (
            <Checkbox key={n} label={l} value={String(n)} {...register('weekdays')} />
          ))}
        </div>
      </fieldset>
      <div className="grid grid-cols-2 gap-3">
        <Field label="From (optional)" error={errors.validFrom?.message}>
          {(a) => <Input {...a} type="date" {...register('validFrom')} />}
        </Field>
        <Field label="To (optional)" error={errors.validTo?.message}>
          {(a) => <Input {...a} type="date" {...register('validTo')} />}
        </Field>
      </div>
      <Field label="Priority" hint="0 to 100. Higher wins." error={errors.priority?.message}>
        {(a) => <Input {...a} type="number" inputMode="numeric" min={0} max={100} className="max-w-32" {...register('priority', { valueAsNumber: true })} />}
      </Field>
      <div className="flex flex-wrap gap-3">
        <Button type="submit" disabled={isSubmitting}>
          {isSubmitting ? 'Saving…' : plan ? 'Save rate' : 'Add rate'}
        </Button>
        <Button variant="secondary" onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
