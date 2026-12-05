'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { koboToNaira, nairaToKobo, planSchema, updatePlanSchema } from '@p3/shared';
import { PageHeader } from '@/components/brand';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { Chip } from '@/components/ui/chip';
import { Dialog, DialogActions } from '@/components/ui/dialog';
import { Checkbox, Field, FormError, Input, Textarea } from '@/components/ui/field';
import { ErrorState, Loading, Skeleton } from '@/components/ui/states';
import { api, ApiError, errorMessage } from '@/lib/api';
import { naira } from '@/lib/format';
import { capText, count, usePlans, useUsage, type Plan } from '@/lib/platform';
import { cn } from '@/lib/utils';
import { formResolver } from '@/lib/zod-messages';

export default function PlansPage() {
  const plans = usePlans();
  const usage = useUsage();
  const [editing, setEditing] = useState<Plan | 'new' | null>(null);
  const list = plans.data ?? [];
  // Highlight the plan most businesses are on.
  const busiest = list.reduce<Plan | null>((a, p) => (!a || p.tenantCount > a.tenantCount ? p : a), null);
  const month = usage.data ? new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${usage.data.month}-15T12:00:00Z`)) : '';
  const rows = [...(usage.data?.tenants ?? [])].sort((a, b) => b.whatsapp.total + b.aiReplies - (a.whatsapp.total + a.aiReplies));

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Plans and usage"
        description="Plans set the price shown and the monthly limits. No payments are taken in this version."
        actions={
          <Button onClick={() => setEditing('new')}>
            <Plus strokeWidth={2} aria-hidden /> New plan
          </Button>
        }
      />
      {plans.isPending ? (
        <Skeleton rows={2} />
      ) : plans.isError ? (
        <ErrorState error={plans.error} retry={() => void plans.refetch()} />
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-4">
          {list.map((p) => {
            const hi = p.id === busiest?.id && p.tenantCount > 0;
            return (
              <li key={p.id} className={cn('flex flex-col gap-1.5 rounded-[var(--radius-card)] p-5', hi ? 'on-dark bg-ink text-white' : 'border border-line bg-card')}>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-heading text-base font-semibold tracking-[0.04em] uppercase">{p.name}</h2>
                  {!p.isActive && <Chip>Hidden</Chip>}
                </div>
                <span className={cn('font-heading text-display font-semibold', hi ? 'text-leaf' : 'text-green')}>
                  {naira(p.priceKobo)}
                  <span className="text-base font-normal">/mo</span>
                </span>
                <span className={cn('text-sm', hi ? 'text-night-ink' : 'text-ink-soft')}>
                  {p.tenantCount} {p.tenantCount === 1 ? 'business' : 'businesses'}
                </span>
                <dl className="mt-2 flex flex-col gap-1">
                  {[
                    ['WhatsApp messages', capText(p.waMessageCap)],
                    ['AI replies', capText(p.aiReplyCap)],
                    ['Team seats', capText(p.staffSeatCap)],
                  ].map(([k, v]) => (
                    <div key={k} className="flex justify-between gap-3">
                      <dt className={hi ? 'text-night-ink' : 'text-ink-soft'}>{k}</dt>
                      <dd className="font-semibold">{v}</dd>
                    </div>
                  ))}
                </dl>
                <Button variant={hi ? 'secondary' : 'outline'} className={cn('mt-3', hi && 'border-0 bg-leaf text-ink hover:bg-[#cfdeb3]')} onClick={() => setEditing(p)}>
                  Edit plan
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      <Card className="p-0 sm:p-0">
        <div className="flex flex-wrap items-baseline justify-between gap-2 px-5 pt-5 sm:px-6">
          <CardTitle>Usage{month ? ` · ${month}` : ''}</CardTitle>
          <span className="text-sm text-ink-soft">Months follow Lagos time</span>
        </div>
        {usage.isPending ? (
          <Loading className="px-6" />
        ) : usage.isError ? (
          <ErrorState className="px-6" error={usage.error} retry={() => void usage.refetch()} />
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-base">
              <caption className="sr-only">Usage this month by business</caption>
              <thead>
                <tr className="text-sm font-semibold tracking-[0.06em] text-ink-soft uppercase">
                  <th scope="col" className="px-5 py-3 font-semibold sm:px-6">Business</th>
                  <th scope="col" className="px-3 py-3 text-right font-semibold">Templates</th>
                  <th scope="col" className="px-3 py-3 text-right font-semibold">Service replies</th>
                  <th scope="col" className="px-3 py-3 text-right font-semibold">SMS</th>
                  <th scope="col" className="px-3 py-3 text-right font-semibold">AI replies</th>
                  <th scope="col" className="px-5 py-3 text-right font-semibold sm:px-6">Bookings</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((u) => (
                  <tr key={u.tenant.id} className="border-t border-line-soft">
                    <th scope="row" className="px-5 py-2.5 font-normal sm:px-6">
                      <Link href={`/admin/businesses/${u.tenant.id}`} className="flex min-h-11 flex-col justify-center hover:underline">
                        <span className="font-semibold">{u.tenant.name}</span>
                        <span className="text-sm text-ink-soft">{u.plan.name}</span>
                      </Link>
                    </th>
                    <td className="px-3 py-2.5 text-right tabular-nums">{count(u.whatsapp.templates)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{count(u.whatsapp.service)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{count(u.sms)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{count(u.aiReplies)}</td>
                    <td className="px-5 py-2.5 text-right tabular-nums sm:px-6">{count(u.bookings)}</td>
                  </tr>
                ))}
                <tr className="border-t-2 border-line font-semibold">
                  <th scope="row" className="px-5 py-3 sm:px-6">Total</th>
                  <td className="px-3 py-3 text-right tabular-nums">{count(usage.data.totals.templates)}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{count(usage.data.totals.whatsapp - usage.data.totals.templates)}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{count(usage.data.totals.sms)}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{count(usage.data.totals.aiReplies)}</td>
                  <td className="px-5 py-3 text-right tabular-nums sm:px-6">{count(usage.data.totals.bookings)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <PlanDialog plan={editing} onClose={() => setEditing(null)} />
    </div>
  );
}

const optionalCap = z.union([z.nan(), z.number().int('Use a whole number').min(0).max(10_000_000)]);
const form = z.object({
  code: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9_-]{1,30}$/, 'Use 2–31 lowercase letters, numbers, - or _'),
  name: z.string().trim().min(2, 'Enter a name').max(60),
  description: z.string().max(500),
  price: z.number({ invalid_type_error: 'Enter a price, or 0' }).min(0).max(10_000_000),
  wa: optionalCap,
  ai: optionalCap,
  seats: z.union([z.nan(), z.number().int('Use a whole number').min(1, 'At least 1').max(1000)]),
  isActive: z.boolean(),
});

function PlanDialog({ plan, onClose }: { plan: Plan | 'new' | null; onClose: () => void }) {
  const qc = useQueryClient();
  const p = plan && plan !== 'new' ? plan : undefined;
  const [error, setError] = useState<string>();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const {
    register,
    handleSubmit,
    setError: fieldError,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof form>>({
    resolver: formResolver(form),
    values: {
      code: p?.code ?? '',
      name: p?.name ?? '',
      description: p?.description ?? '',
      price: p ? koboToNaira(p.priceKobo) : NaN,
      wa: p?.waMessageCap ?? NaN,
      ai: p?.aiReplyCap ?? NaN,
      seats: p?.staffSeatCap ?? NaN,
      isActive: p?.isActive ?? true,
    },
  });
  const close = () => {
    setError(undefined);
    setConfirmDelete(false);
    onClose();
  };
  const blankToNull = (n: number) => (Number.isNaN(n) ? null : n);

  const save = handleSubmit(async (v) => {
    setError(undefined);
    const fields = {
      name: v.name,
      description: v.description.trim() || null,
      priceKobo: nairaToKobo(v.price),
      waMessageCap: blankToNull(v.wa),
      aiReplyCap: blankToNull(v.ai),
      staffSeatCap: blankToNull(v.seats),
      isActive: v.isActive,
    };
    try {
      if (p) await api(`/platform/plans/${p.code}`, { method: 'PATCH', body: updatePlanSchema.parse(fields) });
      else await api('/platform/plans', { method: 'POST', body: planSchema.parse({ ...fields, code: v.code }) });
      await qc.invalidateQueries({ queryKey: ['platform'] });
      close();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) fieldError('code', { message: 'A plan with this code already exists' });
      else setError(errorMessage(e));
    }
  });

  const remove = useMutation({
    mutationFn: () => api<{ deleted?: boolean; deactivated?: boolean }>(`/platform/plans/${p!.code}`, { method: 'DELETE' }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['platform'] });
      close();
    },
    onError: (e) => setError(errorMessage(e)),
  });

  return (
    <Dialog open={!!plan} onClose={close} title={p ? `Edit ${p.name}` : 'New plan'} description="Leave a limit empty for unlimited.">
      <form onSubmit={save} noValidate className="flex flex-col gap-4">
        <FormError>{error}</FormError>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Name" error={errors.name?.message}>
            {(a) => <Input {...a} autoFocus {...register('name')} />}
          </Field>
          <Field label="Code" hint={p ? 'Can’t be changed' : 'For example, growth'} error={errors.code?.message}>
            {(a) => <Input {...a} readOnly={!!p} className={p ? 'bg-stone' : undefined} {...register('code')} />}
          </Field>
        </div>
        <Field label="Price per month (₦)" error={errors.price?.message}>
          {(a) => <Input {...a} type="number" inputMode="numeric" min={0} {...register('price', { valueAsNumber: true })} />}
        </Field>
        <div className="grid grid-cols-3 items-end gap-3">
          <Field label="WhatsApp messages" error={errors.wa?.message}>
            {(a) => <Input {...a} type="number" inputMode="numeric" min={0} placeholder="Unlimited" {...register('wa', { valueAsNumber: true })} />}
          </Field>
          <Field label="AI replies" error={errors.ai?.message}>
            {(a) => <Input {...a} type="number" inputMode="numeric" min={0} placeholder="Unlimited" {...register('ai', { valueAsNumber: true })} />}
          </Field>
          <Field label="Team seats" error={errors.seats?.message}>
            {(a) => <Input {...a} type="number" inputMode="numeric" min={1} placeholder="Unlimited" {...register('seats', { valueAsNumber: true })} />}
          </Field>
        </div>
        <Field label="Description (optional)">{(a) => <Textarea {...a} rows={2} {...register('description')} />}</Field>
        <Checkbox label="Available for new businesses" {...register('isActive')} />
        <DialogActions>
          {p &&
            (confirmDelete ? (
              <Button variant="destructive" className="mr-auto" disabled={remove.isPending} onClick={() => remove.mutate()}>
                {remove.isPending ? 'Deleting…' : p.tenantCount ? 'Yes, hide it' : 'Yes, delete it'}
              </Button>
            ) : (
              <Button variant="destructive-outline" className="mr-auto" onClick={() => setConfirmDelete(true)}>
                {p.tenantCount ? 'Hide plan' : 'Delete plan'}
              </Button>
            ))}
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? 'Saving…' : 'Save'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
