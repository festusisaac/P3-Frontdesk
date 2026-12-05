'use client';
import { useQueryClient } from '@tanstack/react-query';
import { Copy } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { platformCreateTenantSchema } from '@p3/shared';
import { api, ApiError, errorMessage } from '@/lib/api';
import { VERTICAL_LABEL } from '@/lib/format';
import { usePlans } from '@/lib/platform';
import { formResolver } from '@/lib/zod-messages';
import { Button, ButtonLink } from './ui/button';
import { Dialog, DialogActions } from './ui/dialog';
import { Field, FormError, Input, Select, Textarea } from './ui/field';

const form = z.object({
  name: z.string().trim().min(2, 'Enter the business name').max(120),
  slug: z
    .string()
    .trim()
    .min(3, 'At least 3 characters')
    .max(48)
    .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, 'Use lowercase letters, numbers and dashes'),
  vertical: z.enum(['salon', 'hotel', 'clinic', 'general_sme']),
  plan: z.string(),
  email: z.string().trim().email('Enter the owner’s email address'),
  ownerName: z.string().trim().max(80),
  notes: z.string().max(5000),
});

const toSlug = (s: string) =>
  s
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);

/** P3 Hub sets up a new business and gets the owner's invite link to send them. */
export function OnboardDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const plans = usePlans();
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<{ id: string; name: string; inviteUrl: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [slugTouched, setSlugTouched] = useState(false);
  const {
    register,
    handleSubmit,
    setValue,
    reset,
    setError: fieldError,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof form>>({
    resolver: formResolver(form),
    defaultValues: { name: '', slug: '', vertical: 'salon', plan: 'pilot', email: '', ownerName: '', notes: '' },
  });
  const close = () => {
    reset();
    setDone(null);
    setError(undefined);
    setCopied(false);
    setSlugTouched(false);
    onClose();
  };

  const submit = handleSubmit(async (v) => {
    setError(undefined);
    try {
      const r = await api<{ tenant: { id: string; name: string }; ownerInvite: { inviteUrl: string } }>('/platform/tenants', {
        method: 'POST',
        body: platformCreateTenantSchema.parse({
          business: { name: v.name, slug: v.slug, vertical: v.vertical },
          plan: v.plan || undefined,
          owner: { email: v.email, ...(v.ownerName.length >= 2 ? { name: v.ownerName } : {}) },
          ...(v.notes.trim() ? { internalNotes: v.notes.trim() } : {}),
        }),
      });
      await qc.invalidateQueries({ queryKey: ['platform'] });
      setDone({ id: r.tenant.id, name: r.tenant.name, inviteUrl: r.ownerInvite.inviteUrl });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'SLUG_TAKEN') fieldError('slug', { message: 'Another business already uses this web address' });
      else setError(errorMessage(e));
    }
  });

  return (
    <Dialog open={open} onClose={close} title={done ? 'Business created' : 'Onboard a business'}>
      {done ? (
        <div className="flex flex-col gap-4">
          <p className="text-base">
            {done.name} is set up. Send this link to the owner so they can set a password and finish setup. It expires in 7 days.
          </p>
          <Field label="Owner invite link">{(a) => <Input {...a} readOnly value={done.inviteUrl} onFocus={(e) => e.currentTarget.select()} />}</Field>
          <DialogActions>
            <Button variant="secondary" onClick={() => void navigator.clipboard.writeText(done.inviteUrl).then(() => setCopied(true))}>
              <Copy strokeWidth={2} aria-hidden /> {copied ? 'Copied' : 'Copy link'}
            </Button>
            <ButtonLink href={`/admin/businesses/${done.id}`} onClick={close}>
              Open business
            </ButtonLink>
          </DialogActions>
        </div>
      ) : (
        <form onSubmit={submit} noValidate className="flex flex-col gap-4">
          <FormError>{error}</FormError>
          <Field label="Business name" error={errors.name?.message}>
            {(a) => (
              <Input
                {...a}
                autoFocus
                {...register('name', {
                  onChange: (e) => {
                    if (!slugTouched) setValue('slug', toSlug(e.target.value));
                  },
                })}
              />
            )}
          </Field>
          <Field label="Web address" hint="Their booking page: /b/your-choice" error={errors.slug?.message}>
            {(a) => <Input {...a} {...register('slug', { onChange: () => setSlugTouched(true) })} />}
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Type">
              {(a) => (
                <Select {...a} {...register('vertical')}>
                  {(['salon', 'hotel', 'clinic', 'general_sme'] as const).map((v) => (
                    <option key={v} value={v}>
                      {VERTICAL_LABEL[v]}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Plan">
              {(a) => (
                <Select {...a} {...register('plan')}>
                  {(plans.data ?? [{ code: 'pilot', name: 'Pilot', isActive: true }])
                    .filter((p) => p.isActive)
                    .map((p) => (
                      <option key={p.code} value={p.code}>
                        {p.name}
                      </option>
                    ))}
                </Select>
              )}
            </Field>
          </div>
          <Field label="Owner’s email" error={errors.email?.message}>
            {(a) => <Input {...a} type="email" autoComplete="off" {...register('email')} />}
          </Field>
          <Field label="Owner’s name (optional)">{(a) => <Input {...a} {...register('ownerName')} />}</Field>
          <Field label="Internal notes (optional)" hint="Only P3 Hub sees these.">
            {(a) => <Textarea {...a} rows={2} {...register('notes')} />}
          </Field>
          <DialogActions>
            <Button variant="secondary" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? 'Creating…' : 'Create business'}
            </Button>
          </DialogActions>
        </form>
      )}
    </Dialog>
  );
}
