'use client';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import type { Session } from '@/lib/api';
import { errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { VERTICAL_LABEL } from '@/lib/format';
import { Logo } from './brand';
import { Button } from './ui/button';
import { Loading } from './ui/states';

function FullPage({ children }: { children: ReactNode }) {
  return <div className="flex min-h-dvh flex-col items-center justify-center gap-6 p-6">{children}</div>;
}

/** Signed-in user with several businesses and none selected yet. */
function PickBusiness({ session }: { session: Session }) {
  const { switchTenant, logout } = useAuth();
  const [error, setError] = useState<string | null>(null);
  return (
    <FullPage>
      <Logo width={96} />
      <div className="flex w-full max-w-md flex-col gap-4 rounded-[var(--radius-card)] border border-line bg-card p-6">
        <h1 className="font-heading text-display font-bold uppercase">Choose a business</h1>
        <p className="text-base text-ink-soft">You work with more than one business. Which one do you want to open?</p>
        {session.memberships.map((m) => (
          <Button
            key={m.tenantId}
            variant="secondary"
            block
            className="justify-between"
            onClick={() => switchTenant(m.tenantId).catch((e) => setError(errorMessage(e)))}
          >
            <span>{m.name}</span>
            <span className="text-sm font-normal text-ink-soft">{VERTICAL_LABEL[m.vertical]}</span>
          </Button>
        ))}
        {error && <p className="text-sm text-danger">{error}</p>}
        <Button variant="link" onClick={() => void logout()}>
          Sign out
        </Button>
      </div>
    </FullPage>
  );
}

/**
 * Client-side gate. The API is the real security boundary; this only decides what to show.
 * need="tenant": a business must be selected. need="platform": a P3 Hub admin.
 */
export function Guard({ need, children }: { need: 'tenant' | 'platform'; children: (s: Session) => ReactNode }) {
  const { session } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  const goLogin = session === null;
  const notAdmin = need === 'platform' && session && !session.user.isPlatformAdmin;
  const adminNoTenant = need === 'tenant' && session && !session.tenant && session.user.isPlatformAdmin;

  useEffect(() => {
    if (goLogin) router.replace(`/login?next=${encodeURIComponent(pathname)}`);
    else if (notAdmin) router.replace('/dashboard');
    else if (adminNoTenant) router.replace('/admin');
  }, [goLogin, notAdmin, adminNoTenant, router, pathname]);

  if (session === undefined || goLogin || notAdmin || adminNoTenant) {
    return (
      <FullPage>
        <Loading label="Opening your front desk…" />
      </FullPage>
    );
  }
  if (need === 'tenant' && !session.tenant) {
    if (session.memberships.length) return <PickBusiness session={session} />;
    return (
      <FullPage>
        <Logo width={96} />
        <p className="max-w-md text-center text-base">Your account isn’t linked to a business yet. Ask the owner to invite you, or contact P3 Hub.</p>
      </FullPage>
    );
  }
  return <>{children(session)}</>;
}
