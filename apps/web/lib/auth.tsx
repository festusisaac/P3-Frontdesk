'use client';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ROLE_PERMISSIONS, type LoginInput, type Permission } from '@p3/shared';
import { api, onSessionChange, refreshSession, setAccessToken, setSupportMode, shareSession, type Session } from './api';

const SUPPORT_KEY = 'p3-support';

/**
 * A P3 Hub support session opens in its own tab as /dashboard#support=<base64 session>. The tab keeps
 * it in sessionStorage (so a reload works) until it expires or staff end it.
 */
function readSupportSession(): Session | null {
  try {
    const m = window.location.hash.match(/^#support=(.+)$/);
    if (m) {
      sessionStorage.setItem(SUPPORT_KEY, decodeURIComponent(atob(m[1]!)));
      history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    const raw = sessionStorage.getItem(SUPPORT_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Session;
    if (!s.support || new Date(s.support.expiresAt).getTime() <= Date.now()) {
      sessionStorage.removeItem(SUPPORT_KEY);
      return null;
    }
    return s;
  } catch {
    return null;
  }
}

/** Link that opens a support session in a new tab. */
export function supportLink(s: Session) {
  return `/dashboard#support=${btoa(encodeURIComponent(JSON.stringify(s)))}`;
}

interface AuthState {
  /** undefined while the first refresh is in flight */
  session: Session | null | undefined;
  login(input: LoginInput): Promise<Session>;
  logout(): Promise<void>;
  switchTenant(tenantId: string): Promise<Session>;
  /** Replace the session, e.g. after register or invite/accept */
  adopt(s: Session): void;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [session, setSession] = useState<Session | null | undefined>(undefined);

  const adopt = useCallback((s: Session | null) => {
    setAccessToken(s?.accessToken ?? null);
    setSession(s);
  }, []);

  useEffect(() => {
    // A refresh, or a login / business switch in another tab. A different business means the
    // cached data belongs to the old one.
    onSessionChange((s) =>
      setSession((prev) => {
        if (prev?.tenant?.id !== s?.tenant?.id || prev?.user.id !== s?.user.id) qc.clear();
        return s;
      }),
    );
    const support = readSupportSession();
    if (support) {
      setSupportMode(true);
      setAccessToken(support.accessToken);
      setSession(support);
    }
    // Customer pages (/b/…) never use a staff login, so don't try to restore one there.
    else if (window.location.pathname.startsWith('/b/')) setSession(null);
    else void refreshSession().then((s) => setSession(s));
    return () => onSessionChange(null);
  }, [qc]);

  const value = useMemo<AuthState>(
    () => ({
      session,
      adopt,
      async login(input) {
        const s = await api<Session>('/auth/login', { method: 'POST', body: input, auth: false });
        qc.clear();
        adopt(s);
        shareSession(s);
        return s;
      },
      async logout() {
        if (session?.support) {
          // Ending a support session: drop the token and return this tab to the admin's own login.
          sessionStorage.removeItem(SUPPORT_KEY);
          setSupportMode(false);
          qc.clear();
          adopt(await refreshSession());
          return;
        }
        await api('/auth/logout', { method: 'POST', auth: false }).catch(() => undefined);
        qc.clear();
        adopt(null);
        shareSession(null);
      },
      async switchTenant(tenantId) {
        const s = await api<Session>('/auth/switch-tenant', { method: 'POST', body: { tenantId } });
        qc.clear();
        adopt(s);
        shareSession(s);
        return s;
      },
    }),
    [session, adopt, qc],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}

/** Where a signed-in user should land. */
export function homeFor(s: Session): string {
  if (s.tenant) return '/dashboard';
  if (s.user.isPlatformAdmin) return '/admin';
  return '/dashboard';
}

/** What the signed-in member may do in the current business (mirrors the API's permission matrix). */
export function useCan() {
  const { session } = useAuth();
  const role = session?.tenant?.role;
  return (p: Permission) => !!role && ROLE_PERMISSIONS[role].includes(p);
}
