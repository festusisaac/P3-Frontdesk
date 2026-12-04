import type { ApiErrorBody } from '@p3/shared';

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Fetch wrapper for the NestJS API. Throws ApiError with the server's { error: { code, message } }.
 * The access token is held in memory by the caller; the refresh token is an httpOnly cookie,
 * hence credentials: 'include'.
 */
export async function api<T>(path: string, init: RequestInit & { token?: string } = {}): Promise<T> {
  const { token, headers, ...rest } = init;
  const res = await fetch(`${API_URL}/api${path}`, {
    credentials: 'include',
    ...rest,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as ApiErrorBody | null;
    throw new ApiError(res.status, body?.error.code ?? 'INTERNAL', body?.error.message ?? res.statusText);
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}
