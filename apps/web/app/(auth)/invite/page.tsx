'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { acceptInviteSchema } from '@p3/shared';
import { AuthSplit } from '@/components/auth-split';
import { Button, ButtonLink } from '@/components/ui/button';
import { Field, FormError, Input } from '@/components/ui/field';
import { api, ApiError, errorMessage, shareSession, type Session } from '@/lib/api';
import { homeFor, useAuth } from '@/lib/auth';
import { formResolver } from '@/lib/zod-messages';

const form = z
  .object({
    name: z.string().trim().min(2, 'Enter your name').max(80),
    password: z.string().min(10, 'Use at least 10 characters').max(200),
    confirm: z.string(),
  })
  .refine((v) => v.password === v.confirm, { path: ['confirm'], message: 'The passwords don’t match' });

function AcceptInvite() {
  const router = useRouter();
  const token = useSearchParams().get('token') ?? '';
  const { adopt } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof form>>({ resolver: formResolver(form), defaultValues: { name: '', password: '', confirm: '' } });

  if (token.length < 10) {
    return (
      <div className="flex w-full max-w-[400px] flex-col gap-4">
        <h2 className="font-heading text-display font-bold uppercase">Invite link not valid</h2>
        <p className="text-base text-stone-ink">This link is incomplete. Open the full link you were sent, or ask the business owner for a new one.</p>
        <ButtonLink href="/login" variant="secondary">
          Go to sign in
        </ButtonLink>
      </div>
    );
  }

  const accept = handleSubmit(async (v) => {
    setError(null);
    try {
      const s = await api<Session>('/auth/invite/accept', {
        method: 'POST',
        auth: false,
        body: acceptInviteSchema.parse({ token, name: v.name, password: v.password }),
      });
      adopt(s);
      shareSession(s);
      router.replace(homeFor(s));
    } catch (e) {
      setError(
        e instanceof ApiError && e.code === 'INVITE_INVALID'
          ? 'This invite has expired or was already used. Ask the business owner for a new link.'
          : e instanceof ApiError && e.code === 'INVALID_CREDENTIALS'
            ? 'You already have a FrontDesk account with this email. Enter that password to join.'
            : errorMessage(e),
      );
    }
  });

  return (
    <form onSubmit={accept} noValidate className="flex w-full max-w-[400px] flex-col gap-5">
      <div className="flex flex-col gap-2">
        <h2 className="font-heading text-display font-bold uppercase">Join your team</h2>
        <p className="text-base text-stone-ink">You’ve been invited to P3 FrontDesk. Set a password to finish. If you already have an account, use that password.</p>
      </div>
      <FormError>{error}</FormError>
      <Field label="Your name" error={errors.name?.message}>
        {(a) => <Input {...a} autoComplete="name" {...register('name')} />}
      </Field>
      <Field label="Password" hint="At least 10 characters." error={errors.password?.message}>
        {(a) => <Input {...a} type="password" autoComplete="new-password" {...register('password')} />}
      </Field>
      <Field label="Type it again" error={errors.confirm?.message}>
        {(a) => <Input {...a} type="password" autoComplete="new-password" {...register('confirm')} />}
      </Field>
      <Button type="submit" size="lg" block disabled={isSubmitting}>
        {isSubmitting ? 'Joining…' : 'Join and sign in'}
      </Button>
    </form>
  );
}

export default function InvitePage() {
  return (
    <AuthSplit>
      <Suspense>
        <AcceptInvite />
      </Suspense>
    </AuthSplit>
  );
}
