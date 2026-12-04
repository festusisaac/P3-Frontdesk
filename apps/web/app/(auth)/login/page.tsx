'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { loginSchema, type LoginInput } from '@p3/shared';
import { api, ApiError } from '@/lib/api';

/** Email + password login (§5). Validates with the same zod schema as the API. */
export default function LoginPage() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginInput>({ resolver: zodResolver(loginSchema) });

  async function onSubmit(values: LoginInput) {
    setError(null);
    try {
      await api('/auth/login', { method: 'POST', body: JSON.stringify(values) });
      router.push('/dashboard');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not reach the server');
    }
  }

  return (
    <main className="grid min-h-dvh place-items-center bg-muted p-6">
      <form onSubmit={handleSubmit(onSubmit)} className="w-full max-w-sm space-y-4 rounded-lg border bg-background p-6 shadow-sm">
        <div>
          <h1 className="text-xl font-semibold">Sign in to P3 FrontDesk</h1>
          <p className="text-sm text-muted-foreground">Manage bookings, chats and your queue.</p>
        </div>
        <label className="block space-y-1">
          <span className="text-sm font-medium">Email</span>
          <input type="email" autoComplete="email" {...register('email')} className="w-full rounded-md border px-3 py-2" />
          {errors.email && <span className="text-xs text-red-600">{errors.email.message}</span>}
        </label>
        <label className="block space-y-1">
          <span className="text-sm font-medium">Password</span>
          <input
            type="password"
            autoComplete="current-password"
            {...register('password')}
            className="w-full rounded-md border px-3 py-2"
          />
          {errors.password && <span className="text-xs text-red-600">{errors.password.message}</span>}
        </label>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <button
          type="submit"
          disabled={isSubmitting}
          className="w-full rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
        >
          {isSubmitting ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </main>
  );
}
