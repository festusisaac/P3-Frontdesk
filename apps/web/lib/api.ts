import type { ApiErrorBody } from '@p3/shared';

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

/** The public part of a session, as returned by login, refresh, switch-tenant and invite/accept. */
export interface Membership {
  tenantId: string;
  name: string;
  slug: string;
  vertical: 'hotel' | 'salon' | 'clinic' | 'general_sme';
  role: 'owner' | 'manager' | 'staff';
  status: 'onboarding' | 'active' | 'suspended';
}
export interface Session {
  accessToken: string;
  user: { id: string; email: string; name: string | null; isPlatformAdmin: boolean };
  tenant: { id: string; name: string; slug: string; vertical: Membership['vertical']; role: Membership['role'] } | null;
  memberships: Membership[];
  /** Set in a P3 Hub support tab: a 60-minute owner token with no refresh cookie. */
  support?: { expiresAt: string };
}

// The access token lives in memory only. The refresh token is the httpOnly p3_rt cookie.
let accessToken: string | null = null;
let onSession: ((s: Session | null) => void) | null = null;
/** A support tab keeps its own token: no refresh, and it ignores sign-ins shared by other tabs. */
let supportMode = false;
export function setSupportMode(on: boolean) {
  supportMode = on;
}

export function setAccessToken(token: string | null) {
  accessToken = token;
}
export function getAccessToken() {
  return accessToken;
}
/** The auth provider subscribes so a silent refresh also updates React state. */
export function onSessionChange(fn: ((s: Session | null) => void) | null) {
  onSession = fn;
}

async function raw(path: string, init: RequestInit, token: string | null): Promise<Response> {
  const isForm = init.body instanceof FormData;
  return fetch(`${API_URL}/api${path}`, {
    credentials: 'include',
    ...init,
    headers: {
      ...(isForm || init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...init.headers,
    },
  });
}

async function toError(res: Response): Promise<ApiError> {
  const body = (await res.json().catch(() => null)) as ApiErrorBody | null;
  return new ApiError(res.status, body?.error?.code ?? 'INTERNAL', body?.error?.message ?? res.statusText, body?.error?.details);
}

/*
 * Refresh tokens rotate, and a reused one revokes the whole session. So only one refresh may run at
 * a time, across every open tab (the queue board and the TV display are often open together):
 * - within a tab, callers share one promise;
 * - across tabs, a Web Lock serialises refreshes, and the tab that refreshed shares the new session
 *   on a BroadcastChannel, so a tab that waited uses it instead of reusing the old cookie.
 */
const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('p3-session') : null;
let shared: { s: Session; at: number } | null = null;
channel?.addEventListener('message', (e: MessageEvent<Session>) => {
  if (supportMode) return;
  shared = { s: e.data, at: Date.now() };
  accessToken = e.data.accessToken;
  onSession?.(e.data);
});

async function doRefresh(): Promise<Session | null> {
  // Another tab refreshed while we waited for the lock: use its session.
  if (shared && Date.now() - shared.at < 20_000) return shared.s;
  const res = await raw('/auth/refresh', { method: 'POST' }, null);
  if (!res.ok) {
    accessToken = null;
    onSession?.(null);
    return null;
  }
  const s = (await res.json()) as Session;
  accessToken = s.accessToken;
  onSession?.(s);
  channel?.postMessage(s);
  return s;
}

let refreshing: Promise<Session | null> | null = null;
export function refreshSession(): Promise<Session | null> {
  if (supportMode) {
    // The support token has expired (there is no refresh cookie for it): fall back to the admin's own login.
    supportMode = false;
    sessionStorage.removeItem('p3-support');
  }
  refreshing ??= (async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.locks) return await navigator.locks.request('p3-refresh', doRefresh);
      return await doRefresh();
    } catch {
      return null;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/** After login, switch-tenant or logout in this tab, keep other tabs in step. */
export function shareSession(s: Session | null) {
  if (supportMode) return;
  shared = s ? { s, at: Date.now() } : null;
  if (s) channel?.postMessage(s);
}

type ApiInit = Omit<RequestInit, 'body'> & { body?: unknown; auth?: boolean };

/**
 * Fetch wrapper for the NestJS API. Sends the in-memory access token, refreshes it once on a 401,
 * and throws ApiError with the server's { error: { code, message } }.
 */
export async function api<T>(path: string, init: ApiInit = {}): Promise<T> {
  const { body, auth = true, ...rest } = init;
  const req: RequestInit = {
    ...rest,
    body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
  };
  let res = await raw(path, req, auth ? accessToken : null);
  if (res.status === 401 && auth && !path.startsWith('/auth/')) {
    const s = await refreshSession();
    if (s) res = await raw(path, req, s.accessToken);
  }
  if (!res.ok) throw await toError(res);
  if (res.status === 204) return undefined as T;
  const type = res.headers.get('content-type') ?? '';
  return (type.includes('json') ? await res.json() : await res.text()) as T;
}

/** Download a file (CSV / JSON export) with the access token, then save it in the browser. */
export async function download(path: string, filename: string) {
  let res = await raw(path, { method: 'GET' }, accessToken);
  if (res.status === 401) {
    const s = await refreshSession();
    if (s) res = await raw(path, { method: 'GET' }, s.accessToken);
  }
  if (!res.ok) throw await toError(res);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** A short, human message for any error thrown by api(). */
export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof TypeError) return 'We could not reach the server. Check your connection and try again.';
  return 'Something went wrong. Please try again.';
}
