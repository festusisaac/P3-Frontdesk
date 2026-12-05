'use client';
import { formResolver } from '@/lib/zod-messages';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { loginSchema, type LoginInput } from '@p3/shared';
import { AuthSplit } from '@/components/auth-split';
import { Button } from '@/components/ui/button';
import { Field, FormError, Input } from '@/components/ui/field';
import { ApiError, errorMessage } from '@/lib/api';
import { homeFor, useAuth } from '@/lib/auth';

function loginError(e: unknown) {
  if (e instanceof ApiError) {
    if (e.code === 'INVALID_CREDENTIALS') return 'That email and password don’t match. Check them and try again.';
    if (e.code === 'RATE_LIMITED') return 'Too many tries. Wait a minute, then try again.';
    if (e.code === 'ACCOUNT_DISABLED') return 'This account has been turned off. Contact P3 Hub.';
    if (e.code === 'TENANT_SUSPENDED') return 'This business is suspended. Contact P3 Hub.';
  }
  return errorMessage(e);
}

/** Only allow redirects within this app. */
function safeNext(next: string | null) {
  return next && next.startsWith('/') && !next.startsWith('//') ? next : null;
}

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const { session, login } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginInput>({ resolver: formResolver(loginSchema) });

  // Already signed in (refresh cookie still valid): skip the form.
  useEffect(() => {
    if (session) router.replace(safeNext(params.get('next')) ?? homeFor(session));
  }, [session, params, router]);

  async function onSubmit(values: LoginInput) {
    setError(null);
    try {
      await login(values);
    } catch (e) {
      setError(loginError(e));
    }
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate className="flex w-full max-w-[400px] flex-col gap-5">
      <div className="flex flex-col gap-2">
        <h2 className="font-heading text-display font-bold uppercase">Sign in</h2>
        <p className="text-base text-stone-ink">Welcome back. Sign in to see today’s bookings.</p>
      </div>
      <FormError>{error}</FormError>
      <Field label="Email" error={errors.email?.message && 'Enter a valid email address.'}>
        {(a) => <Input {...a} type="email" autoComplete="email" placeholder="you@business.ng" {...register('email')} />}
      </Field>
      <Field label="Password" error={errors.password && 'Enter your password.'}>
        {(a) => <Input {...a} type="password" autoComplete="current-password" {...register('password')} />}
      </Field>
      <Button type="submit" size="lg" block disabled={isSubmitting || session === undefined}>
        {isSubmitting ? 'Signing in…' : 'Sign in'}
      </Button>
      <p className="border-t border-line pt-5 text-sm text-stone-ink">
        Forgotten your password, or new to P3 FrontDesk? Contact P3 Hub Consulting and we’ll set you up.
      </p>
    </form>
  );
}

export default function LoginPage() {
  return (
    <AuthSplit>
      <Suspense>
        <LoginForm />
      </Suspense>
    </AuthSplit>
  );
}
